import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDisk, StorageDisk, type StoredUpload } from '@nestjs/storage';
import { isUniqueViolation } from '../db/errors.js';
import type { OrganisationImageKind } from '../db/schema.js';
import { TenantDb, type TenantTx } from '../db/tenant-db.js';
import { FILES_DISK } from '../storage/storage.options.js';
import { TenantsRepository } from '../tenancy/tenants.repository.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import type { UpdateOrganisationDto } from './dto/organisation.dto.js';
import { OrganisationRepository, type OrganisationImageRow, type OrganisationLogo, type OrganisationRow } from './organisation.repository.js';
import { MAX_ORGANISATION_IMAGES_PER_KIND, SVG } from './organisation-files.js';
import { DEFAULT_STATE_CODE, gstinProblem, INDIAN_STATES, PIN_CODE, prefixProblem, svgProblem } from './organisation.rules.js';

const LOGO_LINK_TTL = '15m';

/** The profile as the API returns it: the logo as a short-lived signed link. */
export interface PublicOrganisation {
  name: string;
  gstin: string | null;
  /** Starts invoice, receipt and payment numbers: INF → INF-0001. */
  docPrefix: string | null;
  address: string | null;
  pinCode: string | null;
  stateCode: string;
  stateName: string;
  logo: { url: string; name: string; size: number; contentType: string } | null;
  /** Seals in use, oldest first: the one source other modules take them from (§4a). */
  seals: PublicOrganisationImage[];
  /** Authorised signatures in use, oldest first. */
  signatures: PublicOrganisationImage[];
  updatedAt: string | null;
}

/** A seal or signature as the API returns it: its file as a short-lived signed link. */
export interface PublicOrganisationImage {
  id: string;
  title: string;
  url: string;
  name: string;
  size: number;
  contentType: string;
  createdAt: string;
}

const KIND_NOUN: Record<OrganisationImageKind, string> = { seal: 'seal', signature: 'signature' };

const blankToNull = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

/**
 * Admin › Manage › Organisation (docs/organisation-plan.md): name, GSTIN,
 * document prefix, logo, address, PIN code and state. Owner only.
 */
@Injectable()
export class OrganisationService {
  private readonly logger = new Logger(OrganisationService.name);

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly organisation: OrganisationRepository,
    private readonly tenants: TenantsRepository,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
  ) {}

  async get(actor: Actor): Promise<PublicOrganisation> {
    const { row, images } = await this.tenantDb.run(actor.tenant.id, (tx) => this.read(tx));
    return this.toPublic(actor.tenant.name, row, images);
  }

  /** Adds a seal or signature from the file just uploaded (§4a). */
  async addImage(
    actor: Actor,
    file: StoredUpload,
    kind: OrganisationImageKind,
    titleInput: string,
    name: string,
  ): Promise<PublicOrganisation> {
    const title = titleInput.trim();
    const refuse = (error: Error): never => {
      this.deleteStoredFile(file.key);
      throw error;
    };
    if (!title) refuse(new BadRequestException('Give it a title.'));
    if (file.contentType === SVG) {
      const problem = svgProblem(await this.files.getText(file.key));
      if (problem) refuse(new BadRequestException(problem));
    }
    let result: { row: OrganisationRow | null; images: OrganisationImageRow[]; added: OrganisationImageRow | null };
    try {
      result = await this.tenantDb.run(actor.tenant.id, async (tx) => {
        const added = await this.organisation.addImage(tx, {
          tenantId: actor.tenant.id,
          userId: actor.user.id,
          kind,
          title,
          key: file.key,
          name,
          size: file.size,
          contentType: file.contentType,
          max: MAX_ORGANISATION_IMAGES_PER_KIND,
        });
        return { ...(await this.read(tx)), added };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        refuse(new ConflictException(`There's already a ${KIND_NOUN[kind]} called “${title}”. Use another title.`));
      }
      // The insert didn't happen: the uploaded file isn't kept.
      return refuse(error as Error);
    }
    if (!result.added) {
      refuse(
        new BadRequestException(
          `You can keep up to ${MAX_ORGANISATION_IMAGES_PER_KIND} ${KIND_NOUN[kind]}s. Remove one first.`,
        ),
      );
    }
    return this.toPublic(actor.tenant.name, result.row, result.images);
  }

  async renameImage(actor: Actor, id: string, titleInput: string): Promise<PublicOrganisation> {
    const title = titleInput.trim();
    if (!title) throw new BadRequestException('Give it a title.');
    try {
      const { row, images, found } = await this.tenantDb.run(actor.tenant.id, async (tx) => {
        const found = await this.organisation.renameImage(tx, id, title);
        return { ...(await this.read(tx)), found };
      });
      if (!found) throw new NotFoundException('That seal or signature no longer exists.');
      return this.toPublic(actor.tenant.name, row, images);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(`Another one is already called “${title}”.`);
      throw error;
    }
  }

  /** Removes it from the lists. The file stays: documents that printed it still show it. */
  async archiveImage(actor: Actor, id: string): Promise<PublicOrganisation> {
    const { row, images, found } = await this.tenantDb.run(actor.tenant.id, async (tx) => {
      const found = await this.organisation.archiveImage(tx, id);
      return { ...(await this.read(tx)), found };
    });
    if (!found) throw new NotFoundException('That seal or signature no longer exists.');
    return this.toPublic(actor.tenant.name, row, images);
  }

  /** The profile row and the images in use. */
  private async read(tx: TenantTx): Promise<{ row: OrganisationRow | null; images: OrganisationImageRow[] }> {
    const row = await this.organisation.find(tx);
    const images = await this.organisation.listImages(tx);
    return { row, images };
  }

  async update(actor: Actor, dto: UpdateOrganisationDto): Promise<PublicOrganisation> {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Give the organisation a name.');
    const stateCode = dto.stateCode;
    if (!INDIAN_STATES[stateCode]) throw new BadRequestException('Choose a state from the list.');

    const gstin = blankToNull(dto.gstin)?.toUpperCase() ?? null;
    const gstinError = gstin && gstinProblem(gstin, stateCode);
    if (gstinError) throw new BadRequestException(gstinError);

    // Typed as INF or INF-: the hyphen is added when numbers are made.
    const docPrefix = blankToNull(dto.docPrefix)?.toUpperCase().replace(/-+$/, '') || null;
    const prefixError = docPrefix && prefixProblem(docPrefix);
    if (prefixError) throw new BadRequestException(prefixError);

    const pinCode = blankToNull(dto.pinCode);
    if (pinCode && !PIN_CODE.test(pinCode)) {
      throw new BadRequestException('A PIN code is 6 digits, like 682001.');
    }

    const { row, images } = await this.tenantDb.run(actor.tenant.id, async (tx) => ({
      row: await this.organisation.save(tx, actor.tenant.id, actor.user.id, {
        gstin,
        docPrefix,
        address: blankToNull(dto.address),
        pinCode,
        stateCode,
      }),
      images: await this.organisation.listImages(tx),
    }));
    // The name is the company's own (tenants.name), saved on the owner connection.
    if (name !== actor.tenant.name) await this.tenants.rename(actor.tenant.id, name);
    return this.toPublic(name, row, images);
  }

  /** Replaces the logo with the file just uploaded, then deletes the old one. */
  async setLogo(actor: Actor, file: StoredUpload, name: string): Promise<PublicOrganisation> {
    if (file.contentType === SVG) {
      // An SVG is text: read it whole (it's at most 512 KB) and refuse anything but artwork.
      const problem = svgProblem(await this.files.getText(file.key));
      if (problem) {
        this.deleteStoredFile(file.key);
        throw new BadRequestException(problem);
      }
    }
    return this.replaceLogo(actor, {
      key: file.key,
      name,
      size: file.size,
      contentType: file.contentType,
    });
  }

  removeLogo(actor: Actor): Promise<PublicOrganisation> {
    return this.replaceLogo(actor, null);
  }

  /** Saves the new logo (or none) and deletes the old file, unless a sent quote or proposal printed it. */
  private async replaceLogo(actor: Actor, logo: OrganisationLogo | null): Promise<PublicOrganisation> {
    const { row, previousKey, keep, images } = await this.tenantDb.run(actor.tenant.id, async (tx) => {
      const saved = await this.organisation.setLogo(tx, actor.tenant.id, actor.user.id, logo);
      const keep = saved.previousKey !== null && (await this.organisation.logoPrinted(tx, saved.previousKey));
      return { ...saved, keep, images: await this.organisation.listImages(tx) };
    });
    if (previousKey && previousKey !== logo?.key && !keep) this.deleteStoredFile(previousKey);
    return this.toPublic(actor.tenant.name, row, images);
  }

  private async toPublic(
    name: string,
    row: OrganisationRow | null,
    images: OrganisationImageRow[],
  ): Promise<PublicOrganisation> {
    const stateCode = row?.stateCode ?? DEFAULT_STATE_CODE;
    const logo = row?.logo
      ? {
          url: await this.files.signedUrl(row.logo.key, { expiresIn: LOGO_LINK_TTL, filename: row.logo.name }),
          name: row.logo.name,
          size: row.logo.size,
          contentType: row.logo.contentType,
        }
      : null;
    return {
      name,
      gstin: row?.gstin ?? null,
      docPrefix: row?.docPrefix ?? null,
      address: row?.address ?? null,
      pinCode: row?.pinCode ?? null,
      stateCode,
      stateName: INDIAN_STATES[stateCode] ?? stateCode,
      logo,
      seals: await Promise.all(images.filter((i) => i.kind === 'seal').map((i) => this.publicImage(i))),
      signatures: await Promise.all(images.filter((i) => i.kind === 'signature').map((i) => this.publicImage(i))),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  private async publicImage(image: OrganisationImageRow): Promise<PublicOrganisationImage> {
    return {
      id: image.id,
      title: image.title,
      url: await this.files.signedUrl(image.key, { expiresIn: LOGO_LINK_TTL, filename: image.name }),
      name: image.name,
      size: image.size,
      contentType: image.contentType,
      createdAt: image.createdAt,
    };
  }

  private deleteStoredFile(key: string): void {
    void this.files.delete(key).catch((error: unknown) => {
      this.logger.warn(`Couldn't delete stored file ${key}: ${(error as Error).message}`);
    });
  }
}
