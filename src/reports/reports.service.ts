import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  InjectDisk,
  StorageDisk,
  StorageFileNotFoundError,
} from '@nestjs/storage';
import { FILES_DISK } from '../storage/storage.options.js';
import { cleanFileName, reportFilesPrefix } from './report-files.js';
import { isUniqueViolation } from '../db/errors.js';
import { AccessService } from '../access/access.service.js';
import { TenantDb, type TenantTx } from '../db/tenant-db.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import {
  ReportsRepository,
  type ReportAttachment,
  type ReportChange,
  type ReportLog,
  type ReportsContext,
  type ReportView,
} from './reports.repository.js';
import type { CreateReportDto } from './dto/create-report.dto.js';
import type { UpdateReportDto } from './dto/update-report.dto.js';
import type { UpdateReportSettingsDto } from './dto/update-report-settings.dto.js';

/** How long an author may edit or delete their report after submitting it (database clock). */
export const EDIT_WINDOW_MS = 15 * 60 * 1000;

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

/** Only owners edit others' reports, add remarks and change settings. */
const isOwner = (actor: Actor) => actor.user.role === 'owner';
/** Whose reports a viewer sees: everyone's, their own plus staff members', or their own. */
type ReportScope = 'all' | 'staff' | 'own';

/**
 * IANA names only ("Region/City" or UTC): Postgres reads abbreviations like
 * "IST" as Israel time. Intl accepts aliases too (Node lists India as the old
 * Asia/Calcutta; Asia/Kolkata must pass), and Postgres knows both spellings.
 */
function isTimezone(value: string): boolean {
  if (value !== 'UTC' && !/^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+$/.test(value))
    return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Weekday of a plain `YYYY-MM-DD` date: 0 = Sunday … 6 = Saturday. */
function weekdayOf(date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function isRealDate(date: string): boolean {
  const [year, month, day] = date.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function normalizeItems(items: string[]): string[] {
  return items.map((item) => {
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 5000) {
      throw new BadRequestException(
        'Each work must be between 1 and 5000 characters.',
      );
    }
    return trimmed;
  });
}

function normalizeUrl(value: string | undefined): string {
  if (!value?.trim()) throw new BadRequestException('Enter the link.');
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new BadRequestException(
      'Enter a valid link, like https://example.com.',
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestException('Links must start with http:// or https://.');
  }
  return url.toString();
}

/** A date a report may cover: real, not after today, not an off day (company timezone). */
function assertDateAllowed(date: string, ctx: ReportsContext): void {
  if (!isRealDate(date)) throw new BadRequestException('Choose a valid date.');
  if (date > ctx.today)
    throw new BadRequestException("Reports can't be dated in the future.");
  const weekday = weekdayOf(date);
  if (ctx.skipDays.includes(weekday)) {
    throw new BadRequestException(
      `${WEEKDAY_NAMES[weekday]} is an off day. Reports can't be dated on it.`,
    );
  }
}

const DUPLICATE = 'You already submitted a report for this date.';

/** Compares attachments by what they point at. */
function attachmentIdentity(a: ReportAttachment | null): string {
  if (!a) return '';
  return a.type === 'url' ? `url:${a.url}` : `file:${a.key}`;
}

/** How long a file's download link works. */
const FILE_LINK_TTL = '15m';

/** A report as the API returns it: a file's storage key becomes a signed download link. */
export type PublicReport = Omit<ReportView, 'attachment'> & {
  attachment:
    | { type: 'url'; url: string }
    | {
        type: 'file';
        name: string;
        size: number;
        contentType: string;
        url: string;
      }
    | null;
};

/** What a new report or an edit asks to attach. */
interface AttachmentRequest {
  attachmentMode: 'keep' | 'none' | 'url' | 'file';
  attachmentUrl?: string;
  fileKey?: string;
  fileName?: string;
}

@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly reports: ReportsRepository,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
    private readonly access: AccessService,
  ) {}

  /**
   * Whose reports someone sees (docs/role-permissions.md): the Owner, all;
   * a role with Reports › View staff reports (Manager), their own plus staff
   * members'; everyone else, their own.
   */
  private async scope(actor: Actor): Promise<ReportScope> {
    if (isOwner(actor)) return 'all';
    const keys = await this.access.keysFor(actor.user);
    return keys.includes('reports.view_staff') ? 'staff' : 'own';
  }

  /** The repository filters for a scope, plus the person filter where it applies. */
  private filters(actor: Actor, scope: ReportScope, userId?: string) {
    if (scope === 'own') return { createdBy: actor.user.id };
    return { createdBy: userId, ownAndStaffOf: scope === 'staff' ? actor.user.id : undefined };
  }

  async list(
    actor: Actor,
    opts: { page: number; pageSize: number; date?: string; userId?: string },
  ) {
    // Own scope ignores a userId; staff scope can't reach past itself with one.
    const filters = this.filters(actor, await this.scope(actor), opts.userId);
    const { items, total } = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.reports.page(tx, {
        page: opts.page,
        pageSize: opts.pageSize,
        reportDate: opts.date,
        ...filters,
      }),
    );
    return {
      items: await Promise.all(items.map((item) => this.toPublic(item))),
      total,
      page: opts.page,
      pageSize: opts.pageSize,
      totalPages: Math.max(1, Math.ceil(total / opts.pageSize)),
    };
  }

  /** Per-day counts for a calendar range; staff only ever see their own. */
  async calendar(
    actor: Actor,
    opts: { from: string; to: string; userId?: string },
  ) {
    if (!isRealDate(opts.from) || !isRealDate(opts.to) || opts.from > opts.to) {
      throw new BadRequestException('Choose a valid date range.');
    }
    const days =
      (Date.parse(`${opts.to}T00:00:00Z`) -
        Date.parse(`${opts.from}T00:00:00Z`)) /
      86_400_000;
    if (days > 62)
      throw new BadRequestException(
        'A calendar range can cover at most 62 days.',
      );
    const filters = this.filters(actor, await this.scope(actor), opts.userId);
    const items = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.reports.daySummaries(tx, {
        ...filters,
        from: opts.from,
        to: opts.to,
        me: actor.user.id,
      }),
    );
    return { items };
  }

  async findOne(id: string, actor: Actor): Promise<PublicReport> {
    const [scope, report] = await Promise.all([
      this.scope(actor),
      this.tenantDb.run(actor.tenant.id, (tx) => this.reports.find(tx, id)),
    ]);
    return this.toPublic(this.visible(report, id, actor, scope));
  }

  async create(dto: CreateReportDto, actor: Actor): Promise<PublicReport> {
    const reportItems = normalizeItems(dto.reports);
    // Checked against storage before the transaction, so no connection waits on it.
    const attachment = await this.requestedAttachment(dto, actor, null);
    const created = await this.tenantDb.run(actor.tenant.id, async (tx) => {
      assertDateAllowed(
        dto.reportDate,
        await this.reports.context(tx, actor.user.id),
      );
      try {
        return await this.reports.create(tx, actor.tenant.id, actor.user.id, {
          reportDate: dto.reportDate,
          reportItems,
          attachment,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException(DUPLICATE);
        throw error;
      }
    });
    return this.toPublic(created);
  }

  async update(
    id: string,
    dto: UpdateReportDto,
    actor: Actor,
  ): Promise<PublicReport> {
    const reportItems = normalizeItems(dto.reports);
    if (dto.attachmentMode !== 'url' && dto.attachmentUrl) {
      throw new BadRequestException('Remove the unused link before saving.');
    }
    // A new file is checked against storage before the transaction.
    const requested =
      dto.attachmentMode === 'keep'
        ? undefined
        : await this.requestedAttachment(dto, actor, id);
    let replacedFileKey: string | null = null;
    const scope = await this.scope(actor);
    const updated = await this.tenantDb.run(actor.tenant.id, async (tx) => {
      const existing = this.assertCanChange(
        await this.reports.find(tx, id),
        id,
        actor,
        'edit',
        scope,
      );
      // Date rules apply when the date moves; a report already on a new off day stays editable.
      if (dto.reportDate !== existing.reportDate) {
        assertDateAllowed(
          dto.reportDate,
          await this.reports.context(tx, actor.user.id),
        );
      }
      const attachment =
        requested === undefined ? existing.attachment : requested;
      const before = attachmentIdentity(existing.attachment);
      const after = attachmentIdentity(attachment);
      const changes: ReportChange[] = [];
      if (dto.reportDate !== existing.reportDate) changes.push('date');
      if (JSON.stringify(reportItems) !== JSON.stringify(existing.reports)) changes.push('works');
      if (before !== after) changes.push('attachment');
      try {
        const row = await this.reports.update(
          tx,
          id,
          { reportDate: dto.reportDate, reportItems, attachment },
          changes,
          actor.user.id,
        );
        if (!row) throw new NotFoundException(`Report ${id} not found.`);
        if (existing.attachment?.type === 'file' && before !== after) {
          replacedFileKey = existing.attachment.key;
        }
        return row;
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException(DUPLICATE);
        throw error;
      }
    });
    // The old file goes only once the report no longer points at it.
    if (replacedFileKey) this.deleteStoredFile(replacedFileKey);
    return this.toPublic(updated);
  }

  async updateRemarks(
    id: string,
    remarks: string | null | undefined,
    actor: Actor,
  ): Promise<PublicReport> {
    // The Owner remarks on any report; a role with View and review staff
    // reports (Manager) on staff members' reports only.
    const scope = await this.scope(actor);
    if (scope === 'own')
      throw new ForbiddenException('Your role can’t add remarks.');
    const next = remarks?.trim() || null;
    const updated = await this.tenantDb.run(actor.tenant.id, async (tx) => {
      if (scope === 'staff') {
        const report = this.visible(await this.reports.find(tx, id), id, actor, scope);
        if (report.createdByRole !== 'staff')
          throw new ForbiddenException('You can add remarks to staff members’ reports only.');
      }
      return this.reports.updateRemarks(tx, id, next, actor.user.id);
    });
    if (!updated) throw new NotFoundException(`Report ${id} not found.`);
    return this.toPublic(updated);
  }

  /** A report's history for the Logs tab: whoever can see the report sees its logs. */
  async logs(id: string, actor: Actor): Promise<{ items: ReportLog[] }> {
    const [scope, found] = await Promise.all([
      this.scope(actor),
      this.tenantDb.run(actor.tenant.id, async (tx) => {
        const report = await this.reports.find(tx, id);
        return { report, items: report ? await this.reports.logs(tx, id) : [] };
      }),
    ]);
    this.visible(found.report, id, actor, scope);
    return { items: found.items };
  }

  async remove(id: string, actor: Actor): Promise<void> {
    const removed = await this.tenantDb.run(actor.tenant.id, async (tx) => {
      const guard = isOwner(actor)
        ? null
        : { userId: actor.user.id, windowMs: EDIT_WINDOW_MS };
      const deleted = await this.reports.remove(tx, id, guard);
      if (deleted) return deleted;
      // Nothing deleted: look the report up only now, to say why.
      const [scope, report] = await Promise.all([this.scope(actor), this.reports.find(tx, id)]);
      this.assertCanChange(report, id, actor, 'delete', scope);
      throw new ForbiddenException(this.windowMessage());
    });
    if (removed.fileKey) this.deleteStoredFile(removed.fileKey);
  }

  async getSettings(actor: Actor) {
    return this.tenantDb.run(actor.tenant.id, (tx) =>
      this.settingsResponse(tx, actor),
    );
  }

  async updateSettings(dto: UpdateReportSettingsDto, actor: Actor) {
    if (!isOwner(actor) && !(await this.access.keysFor(actor.user)).includes('reports.settings'))
      throw new ForbiddenException(
        'Your role can’t change Reports settings.',
      );
    if (!isTimezone(dto.timezone)) {
      throw new BadRequestException(
        'Choose a timezone from the list, like Asia/Kolkata.',
      );
    }
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      await this.reports.upsertSettings(
        tx,
        actor.tenant.id,
        {
          timezone: dto.timezone,
          dueTime: dto.dueTime,
          skipDays: [...dto.skipDays].sort((a, b) => a - b),
        },
        actor.user.id,
      );
      return this.settingsResponse(tx, actor);
    });
  }

  /** People for the person filter: the Owner (everyone), or a manager with View staff reports (themselves and staff). */
  async people(
    actor: Actor,
    opts: { query: string; limit: number; selected?: string },
  ) {
    const scope = await this.scope(actor);
    if (scope === 'own')
      throw new ForbiddenException(
        'Your role can only see your own reports.',
      );
    const items = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.reports.people(tx, {
        ...opts,
        ownAndStaffOf: scope === 'staff' ? actor.user.id : undefined,
      }),
    );
    return { items };
  }

  /**
   * What a create or edit asks to attach. A new file must be one the caller
   * uploaded (their own folder, still in storage); its size and type come from
   * storage, never from the client. An edit may re-send its current file.
   */
  private async requestedAttachment(
    dto: AttachmentRequest,
    actor: Actor,
    reportId: string | null,
  ): Promise<ReportAttachment | null> {
    if (dto.attachmentMode === 'url') {
      return { type: 'url', url: normalizeUrl(dto.attachmentUrl) };
    }
    if (dto.attachmentMode !== 'file') return null;
    const key = dto.fileKey ?? '';
    if (!key) throw new BadRequestException('Upload the file first.');
    const own = reportFilesPrefix(actor.tenant.id, actor.user.id);
    if (!key.startsWith(own) || key.includes('..')) {
      if (reportId) {
        const current = await this.tenantDb.run(actor.tenant.id, (tx) =>
          this.reports.find(tx, reportId),
        );
        if (
          current?.attachment?.type === 'file' &&
          current.attachment.key === key
        ) {
          return current.attachment;
        }
      }
      throw new BadRequestException(
        'That file can’t be attached. Upload it again.',
      );
    }
    try {
      const stored = await this.files.stat(key);
      return {
        type: 'file',
        key,
        name: cleanFileName(dto.fileName ?? key),
        size: stored.size,
        contentType: stored.contentType,
      };
    } catch (error) {
      if (error instanceof StorageFileNotFoundError) {
        throw new BadRequestException(
          'That upload is gone. Upload the file again.',
        );
      }
      throw error;
    }
  }

  /** Swaps a file's storage key for a short-lived download link under its own name. */
  private async toPublic(view: ReportView): Promise<PublicReport> {
    const a = view.attachment;
    if (a?.type !== 'file') return view as PublicReport;
    const url = await this.files.signedUrl(a.key, {
      expiresIn: FILE_LINK_TTL,
      filename: a.name,
    });
    return {
      ...view,
      attachment: {
        type: 'file',
        name: a.name,
        size: a.size,
        contentType: a.contentType,
        url,
      },
    };
  }

  /** Best effort: a file left behind costs storage, not correctness. */
  private deleteStoredFile(key: string): void {
    void this.files.delete(key).catch((error: unknown) => {
      this.logger.warn(
        `Couldn't delete stored file ${key}: ${(error as Error).message}`,
      );
    });
  }

  private async settingsResponse(tx: TenantTx, actor: Actor) {
    const ctx = await this.reports.context(tx, actor.user.id);
    return {
      ...ctx,
      todayIsOffDay: ctx.skipDays.includes(weekdayOf(ctx.today)),
      editWindowMinutes: EDIT_WINDOW_MS / 60_000,
    };
  }

  /** A report outside your scope looks the same as a missing one (404). */
  private visible(
    report: ReportView | null,
    id: string,
    actor: Actor,
    scope: ReportScope,
  ): ReportView {
    const mine = report?.createdBy === actor.user.id;
    const seen =
      scope === 'all' || mine || (scope === 'staff' && report?.createdByRole === 'staff');
    if (!report || !seen) {
      throw new NotFoundException(`Report ${id} not found.`);
    }
    return report;
  }

  /** 404 when hidden or missing; 403 for someone else's report or past the window. */
  private assertCanChange(
    report: ReportView | null,
    id: string,
    actor: Actor,
    verb: 'edit' | 'delete',
    scope: ReportScope,
  ): ReportView {
    const found = this.visible(report, id, actor, scope);
    if (isOwner(actor)) return found;
    if (found.createdBy !== actor.user.id)
      throw new ForbiddenException(`You can only ${verb} your own reports.`);
    if (Date.now() - new Date(found.submittedAt).getTime() > EDIT_WINDOW_MS) {
      throw new ForbiddenException(this.windowMessage());
    }
    return found;
  }

  private windowMessage(): string {
    return `This report can no longer be changed: reports can be edited or deleted for ${EDIT_WINDOW_MS / 60_000} minutes after submitting.`;
  }
}
