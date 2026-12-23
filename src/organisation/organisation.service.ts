import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectDisk, StorageDisk, type StoredUpload } from '@nestjs/storage';
import { TenantDb } from '../db/tenant-db.js';
import { FILES_DISK } from '../storage/storage.options.js';
import { TenantsRepository } from '../tenancy/tenants.repository.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import type { UpdateOrganisationDto } from './dto/organisation.dto.js';
import { OrganisationRepository, type OrganisationRow } from './organisation.repository.js';
import { SVG } from './organisation-files.js';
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
  updatedAt: string | null;
}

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
    const row = await this.tenantDb.run(actor.tenant.id, (tx) => this.organisation.find(tx));
    return this.toPublic(actor.tenant.name, row);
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

    const row = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.organisation.save(tx, actor.tenant.id, actor.user.id, {
        gstin,
        docPrefix,
        address: blankToNull(dto.address),
        pinCode,
        stateCode,
      }),
    );
    // The name is the company's own (tenants.name), saved on the owner connection.
    if (name !== actor.tenant.name) await this.tenants.rename(actor.tenant.id, name);
    return this.toPublic(name, row);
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
    const { row, previousKey } = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.organisation.setLogo(tx, actor.tenant.id, actor.user.id, {
        key: file.key,
        name,
        size: file.size,
        contentType: file.contentType,
      }),
    );
    if (previousKey && previousKey !== file.key) this.deleteStoredFile(previousKey);
    return this.toPublic(actor.tenant.name, row);
  }

  async removeLogo(actor: Actor): Promise<PublicOrganisation> {
    const { row, previousKey } = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.organisation.setLogo(tx, actor.tenant.id, actor.user.id, null),
    );
    if (previousKey) this.deleteStoredFile(previousKey);
    return this.toPublic(actor.tenant.name, row);
  }

  private async toPublic(name: string, row: OrganisationRow | null): Promise<PublicOrganisation> {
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
      updatedAt: row?.updatedAt ?? null,
    };
  }

  private deleteStoredFile(key: string): void {
    void this.files.delete(key).catch((error: unknown) => {
      this.logger.warn(`Couldn't delete stored file ${key}: ${(error as Error).message}`);
    });
  }
}
