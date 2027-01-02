import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDisk, StorageDisk } from '@nestjs/storage';
import { AccessService } from '../access/access.service.js';
import type { ProposalStatus } from '../db/schema.js';
import { TenantDb, type TenantTx } from '../db/tenant-db.js';
import { MediaRepository } from '../media/media.repository.js';
import { INDIAN_STATES } from '../organisation/organisation.rules.js';
import { taxDetails } from '../organisation/tax-details.js';
import { FILES_DISK } from '../storage/storage.options.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { blankCanvas, withCanvas } from './cover-canvas.js';
import { fileKeys, type ProposalBuyer, type SaveProposal } from './document.schema.js';
import type { CreateProposalDto, ListProposalsQuery } from './dto/proposals.dto.js';
import { priceDocument, taxModeFor, totalFits, type DocumentTotals } from './pricing.js';
import { canMove, fallbackPrefix } from './proposal.rules.js';
import {
  type BrandRow,
  type Customer,
  type ImageRow,
  type ProposalRow,
  ProposalsRepository,
  type Snapshot,
} from './proposals.repository.js';
import { DEFAULT_DESIGN, starterPages } from './starter-pages.js';

const LINK_TTL = '15m';
const VALID_DAYS = 30;

const NOT_FOUND = 'That document doesn’t exist, or isn’t yours to see.';

/** Managers and Staff work only with documents they created or are assigned; the Owner with all. */
const scopeOf = (actor: Actor) => (actor.user.role === 'owner' ? null : actor.user.id);

const plusDays = (day: string, days: number) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const todayInIndia = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** Quotes and proposals (docs/proposals-module.md). */
@Injectable()
export class ProposalsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly proposals: ProposalsRepository,
    private readonly access: AccessService,
    private readonly media: MediaRepository,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
  ) {}

  async list(actor: Actor, query: ListProposalsQuery) {
    const { page, pageSize, ...filters } = query;
    const result = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.proposals.list(tx, filters, scopeOf(actor), page, pageSize),
    );
    return { ...result, page, pageSize };
  }

  async forDeal(actor: Actor, dealId: string) {
    const { items } = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.proposals.list(tx, { dealId }, scopeOf(actor), 1, 50),
    );
    return { items };
  }

  /** Only the directories this person can open: someone without the Clients menu doesn't find clients here. */
  async customers(actor: Actor, q?: string) {
    const kinds = await this.customerKinds(actor);
    return { items: await this.tenantDb.run(actor.tenant.id, (tx) => this.proposals.customers(tx, kinds, q)) };
  }

  async people(actor: Actor) {
    return { items: await this.tenantDb.run(actor.tenant.id, (tx) => this.proposals.people(tx)) };
  }

  /** A new draft for a client, a company, or a deal's customer. */
  async create(actor: Actor, dto: CreateProposalDto) {
    const given = [dto.clientId, dto.companyId, dto.dealId].filter(Boolean).length;
    if (given !== 1) throw new BadRequestException('Choose who it’s for.');
    const kinds = await this.customerKinds(actor);
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      let target = { clientId: dto.clientId ?? null, companyId: dto.companyId ?? null };
      if (dto.dealId) {
        const deal = await this.proposals.dealCustomer(tx, dto.dealId, scopeOf(actor));
        if (!deal) throw new NotFoundException('That deal doesn’t exist, or isn’t yours to see.');
        target = deal;
      }
      const kind: Customer['kind'] = target.clientId ? 'client' : 'company';
      // Seeing the deal is enough to address its customer; otherwise it takes that directory's menu.
      const allowed = dto.dealId ? [kind] : kinds;
      const [customer] = await this.proposals.customers(tx, allowed, undefined, { kind, id: (target.clientId ?? target.companyId)! })
        .then((found) => found.filter((c) => c.kind === kind));
      if (!customer) throw new NotFoundException('That customer no longer exists.');
      const seller = await this.proposals.seller(tx);
      const buyer: ProposalBuyer = {
        name: customer.name,
        contact: customer.contact ?? '',
        email: customer.email ?? '',
        phone: customer.phone ?? '',
        address: '',
        gstin: customer.gstin ?? '',
        stateCode: customer.stateCode ?? '',
      };
      const id = await this.proposals.create(tx, {
        kind: dto.kind,
        prefix: seller.docPrefix ?? fallbackPrefix(actor.tenant.name),
        title: `${dto.kind === 'quote' ? 'Quote' : 'Proposal'} for ${customer.name}`.slice(0, 160),
        ...target,
        dealId: dto.dealId ?? null,
        userId: actor.user.id,
        action: 'created',
        details: {},
        body: {
          buyer,
          items: [],
          pages: dto.kind === 'proposal' ? starterPages(customer.name) : [],
          design: dto.kind === 'proposal' ? { ...DEFAULT_DESIGN, cover: false, canvas: blankCanvas() } : DEFAULT_DESIGN,
          notes: '',
          terms: '',
          validUntil: plusDays(todayInIndia(), VALID_DAYS),
          sealId: null,
          signatureId: null,
        },
        totals: priceDocument([], 'none'),
      });
      return { id };
    });
  }

  async get(actor: Actor, id: string) {
    return this.toPublic(actor, await this.tenantDb.run(actor.tenant.id, (tx) => this.findOrFail(tx, actor, id)));
  }

  /** What was sent as version `versionNo`, as it was sent. */
  async version(actor: Actor, id: string, versionNo: number) {
    const snapshot = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.proposals.version(tx, id, versionNo, scopeOf(actor)),
    );
    if (!snapshot) throw new NotFoundException(NOT_FOUND);
    return this.publicDocument(snapshot);
  }

  /** Saves the whole draft. 409 when it was changed or sent somewhere else since it was opened. */
  async save(actor: Actor, id: string, input: SaveProposal) {
    const tax = taxDetails(input.buyer);
    const body: SaveProposal = {
      ...input,
      buyer: { ...input.buyer, gstin: tax.gstin ?? '', stateCode: tax.stateCode ?? '' },
    };
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const row = await this.findOrFail(tx, actor, id, true);
      this.assertEditable(row);
      if (row.revision !== body.revision) throw this.moved();
      this.assertImages(row.images, body.sealId, body.signatureId);
      // Only images new to the document are looked up, so most saves cost nothing more.
      const had = new Set(fileKeys(row));
      const added = fileKeys(body).filter((key) => !had.has(key));
      if (added.length && !(await this.media.usable(tx, added))) {
        throw new BadRequestException('One of the images isn’t in your Media. Upload it again.');
      }
      const totals = this.price(body, this.brandOf(actor, row));
      const saved = await this.proposals.save(tx, id, body, totals, actor.user.id);
      if (!saved) throw this.moved();
      return saved;
    });
  }

  /** Send, accept, decline or revise. Won is never set from here (docs/proposals-module.md §2). */
  async setStatus(actor: Actor, id: string, status: ProposalStatus, revision: number) {
    await this.tenantDb.run(actor.tenant.id, async (tx) => {
      const row = await this.findOrFail(tx, actor, id, true);
      if (row.archivedAt) throw new ConflictException('This document is archived. Restore it first.');
      if (row.revision !== revision) throw this.moved();
      if (!canMove(row.storedStatus, status)) {
        throw new ConflictException(`It can’t go from ${row.storedStatus} to ${status}.`);
      }
      if (status === 'sent') {
        const versionNo = row.versionNo + 1;
        await this.proposals.send(tx, id, versionNo, this.freeze(actor, row), actor.user.id);
      } else {
        await this.proposals.setStatus(tx, id, status, row.versionNo, actor.user.id);
      }
    });
    return this.get(actor, id);
  }

  /** A new draft with the same content and its own number. */
  duplicate(actor: Actor, id: string) {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const row = await this.findOrFail(tx, actor, id);
      const seller = await this.proposals.seller(tx);
      const body = {
        buyer: row.buyer,
        items: row.items,
        pages: row.pages,
        design: row.design,
        notes: row.notes ?? '',
        terms: row.terms ?? '',
        validUntil: plusDays(row.today, VALID_DAYS),
        sealId: row.sealId,
        signatureId: row.signatureId,
      };
      return {
        id: await this.proposals.create(tx, {
          kind: row.kind,
          prefix: seller.docPrefix ?? fallbackPrefix(actor.tenant.name),
          title: row.title,
          clientId: row.clientId,
          companyId: row.companyId,
          dealId: row.dealId,
          userId: actor.user.id,
          action: 'duplicated',
          details: { from: row.code },
          body,
          totals: this.price(body, this.brandOf(actor, row)),
        }),
      };
    });
  }

  async setArchived(actor: Actor, id: string, archived: boolean) {
    await this.tenantDb.run(actor.tenant.id, async (tx) => {
      const row = await this.findOrFail(tx, actor, id, true);
      if (Boolean(row.archivedAt) !== archived) await this.proposals.setArchived(tx, id, archived, actor.user.id);
    });
    return this.get(actor, id);
  }

  async assign(actor: Actor, id: string, ownerId: string) {
    const done = await this.tenantDb.run(actor.tenant.id, (tx) => this.proposals.assign(tx, id, ownerId, actor.user.id));
    if (!done) throw new BadRequestException('Choose someone who can open Proposals & Quotes.');
    return this.get(actor, id);
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await this.tenantDb.run(actor.tenant.id, async (tx) => {
      if (await this.proposals.remove(tx, id, scopeOf(actor))) return;
      await this.findOrFail(tx, actor, id);
      throw new ConflictException('It has been sent, so it can only be archived.');
    });
  }

  /* ── Helpers ───────────────────────────────────────────────────────── */

  private async customerKinds(actor: Actor): Promise<Customer['kind'][]> {
    const keys = new Set(await this.access.keysFor(actor.user));
    return [...(keys.has('clients') ? (['client'] as const) : []), ...(keys.has('companies') ? (['company'] as const) : [])];
  }

  private async findOrFail(tx: TenantTx, actor: Actor, id: string, lock = false): Promise<ProposalRow> {
    const row = await this.proposals.find(tx, id, scopeOf(actor), lock);
    if (!row) throw new NotFoundException(NOT_FOUND);
    if (row.kind === 'proposal' && row.storedStatus === 'draft') row.design = withCanvas(row.design, row.title);
    return row;
  }

  private assertEditable(row: ProposalRow) {
    if (row.archivedAt) throw new ConflictException('This document is archived. Restore it first.');
    if (row.storedStatus !== 'draft') throw new ConflictException('It has been sent. Revise it to make changes.');
  }

  private assertImages(images: ImageRow[], sealId: string | null, signatureId: string | null) {
    const ok = (id: string | null, kind: ImageRow['kind']) => !id || images.some((i) => i.id === id && i.kind === kind);
    if (!ok(sealId, 'seal') || !ok(signatureId, 'signature')) {
      throw new BadRequestException('That seal or signature is no longer in Organisation. Choose another.');
    }
  }

  private moved() {
    return new ConflictException('Someone changed this document since you opened it. Reload to see the latest.');
  }

  private brandOf(actor: Actor, row: ProposalRow): BrandRow {
    return {
      name: actor.tenant.name,
      gstin: row.brand?.gstin ?? null,
      address: row.brand?.address ?? null,
      pinCode: row.brand?.pinCode ?? null,
      stateCode: row.brand?.stateCode ?? '32',
      logoKey: row.brand?.logoKey ?? null,
    };
  }

  private price(doc: Pick<SaveProposal, 'items' | 'buyer'>, brand: BrandRow): DocumentTotals {
    const totals = priceDocument(doc.items, taxModeFor(brand, doc.buyer.stateCode || null));
    if (!totalFits(totals.total)) throw new BadRequestException('The total is too large. Check the quantities and rates.');
    return totals;
  }

  /** The document as it stands, with today's company details: what a draft shows and what sending freezes. */
  private draftSnapshot(actor: Actor, row: ProposalRow): Snapshot {
    const brand = this.brandOf(actor, row);
    const image = (id: string | null) => {
      const found = row.images.find((i) => i.id === id);
      return found ? { title: found.title, key: found.key } : null;
    };
    return {
      code: row.code,
      kind: row.kind,
      title: row.title,
      issuedOn: row.today,
      validUntil: row.validUntil,
      buyer: row.buyer,
      items: row.items,
      pages: row.pages,
      design: row.design,
      notes: row.notes ?? '',
      terms: row.terms ?? '',
      taxMode: taxModeFor(brand, row.buyer.stateCode || null),
      totals: this.price(row, brand),
      brand,
      seal: image(row.sealId),
      signature: image(row.signatureId),
    };
  }

  private freeze(actor: Actor, row: ProposalRow): Snapshot {
    if (row.kind === 'quote' && !row.items.length) throw new BadRequestException('Add at least one item before sending.');
    if (row.items.some((item) => !item.name)) throw new BadRequestException('Every item needs a name before sending.');
    if (row.kind === 'proposal' && !row.design.cover && !row.pages.some((page) => !page.hidden)) {
      throw new BadRequestException('Show at least one page before sending.');
    }
    if (row.validUntil && row.validUntil < row.today) {
      throw new BadRequestException('The valid-until date has passed. Pick a later one.');
    }
    return this.draftSnapshot(actor, row);
  }

  private link(key: string) {
    return this.files.signedUrl(key, { expiresIn: LINK_TTL });
  }

  /** A document with its file keys turned into short-lived links. */
  private async publicDocument(doc: Snapshot) {
    const { logoKey, ...brand } = doc.brand;
    const picture = async (image: { title: string; key: string } | null) =>
      image && { title: image.title, url: await this.link(image.key) };
    const keys = fileKeys(doc);
    const urls = await Promise.all(keys.map((key) => this.link(key)));
    return {
      ...doc,
      brand: {
        ...brand,
        stateName: INDIAN_STATES[brand.stateCode] ?? brand.stateCode,
        logoUrl: logoKey ? await this.link(logoKey) : null,
      },
      seal: await picture(doc.seal),
      signature: await picture(doc.signature),
      files: Object.fromEntries(keys.map((key, index) => [key, urls[index]])),
    };
  }

  private async toPublic(actor: Actor, row: ProposalRow) {
    const draft = row.storedStatus === 'draft';
    const document = draft ? this.draftSnapshot(actor, row) : row.snapshot!;
    const choices = async (kind: ImageRow['kind'], chosen: string | null) =>
      Promise.all(
        row.images
          .filter((i) => i.kind === kind && (!i.archived || i.id === chosen))
          .map(async (i) => ({ id: i.id, title: i.title, url: await this.link(i.key) })),
      );
    return {
      id: row.id,
      kind: row.kind,
      code: row.code,
      title: row.title,
      status: row.status,
      revision: row.revision,
      versionNo: row.versionNo,
      clientId: row.clientId,
      companyId: row.companyId,
      deal: row.dealId ? { id: row.dealId, pipelineName: row.dealPipeline } : null,
      owner: row.ownerId ? { id: row.ownerId, fullName: row.ownerName } : null,
      createdByName: row.createdByName,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      sentAt: row.sentAt,
      decidedAt: row.decidedAt,
      archivedAt: row.archivedAt,
      sealId: row.sealId,
      signatureId: row.signatureId,
      document: await this.publicDocument(document),
      seals: draft ? await choices('seal', row.sealId) : [],
      signatures: draft ? await choices('signature', row.signatureId) : [],
      logs: row.logs,
    };
  }
}
