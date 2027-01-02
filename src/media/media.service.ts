import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDisk, StorageDisk, type StoredUpload } from '@nestjs/storage';
import { cleanFileName } from '../reports/report-files.js';
import type { MediaFolder } from '../db/schema.js';
import { TenantDb } from '../db/tenant-db.js';
import { FILES_DISK } from '../storage/storage.options.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import type { ListMediaQuery } from './dto/media.dto.js';
import { MAX_THUMB_BYTES } from './media-files.js';
import { MediaRepository, type MediaRow } from './media.repository.js';

const LINK_TTL = '15m';
const PAGE_SIZE = 24;

export interface MediaUpload {
  file: StoredUpload;
  thumb?: StoredUpload;
  folder: MediaFolder;
  width?: number;
  height?: number;
}

/** The company's image library, which other modules pick from (docs/cover-studio-and-media-plan.md §4). */
@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly media: MediaRepository,
    @InjectDisk(FILES_DISK) private readonly files: StorageDisk,
  ) {}

  async list(actor: Actor, { page, folder, q }: ListMediaQuery) {
    const { items, hasMore } = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.media.list(tx, actor, { folder, q }, page, PAGE_SIZE),
    );
    return { items: await Promise.all(items.map((row) => this.toPublic(actor, row))), page, hasMore };
  }

  /** Lists a file that's just been stored. If that fails, the file isn't kept. */
  async add(actor: Actor, { file, thumb, folder, width, height }: MediaUpload) {
    let row: MediaRow;
    try {
      if (thumb && thumb.size > MAX_THUMB_BYTES) throw new BadRequestException('The preview image is too large.');
      row = await this.tenantDb.run(actor.tenant.id, (tx) =>
        this.media.add(tx, {
          tenantId: actor.tenant.id,
          userId: actor.user.id,
          folder,
          name: cleanFileName(file.originalname),
          key: file.key,
          thumbKey: thumb?.key ?? null,
          size: file.size,
          contentType: file.contentType,
          width: width ?? null,
          height: height ?? null,
        }),
      );
    } catch (error) {
      for (const key of [file.key, thumb?.key]) if (key) this.discard(key);
      throw error;
    }
    return this.toPublic(actor, row);
  }

  async setArchived(actor: Actor, id: string, archived: boolean): Promise<void> {
    const done = await this.tenantDb.run(actor.tenant.id, (tx) => this.media.setArchived(tx, actor, id, archived));
    if (!done) throw new NotFoundException('That image doesn’t exist, or isn’t yours to remove.');
  }

  private async toPublic(actor: Actor, { uploadedBy, thumbKey, ...row }: MediaRow) {
    const url = await this.link(row.key);
    return {
      ...row,
      url,
      thumbUrl: thumbKey ? await this.link(thumbKey) : url,
      canRemove: row.folder !== 'organisation' && (actor.user.role === 'owner' || uploadedBy === actor.user.id),
    };
  }

  private link(key: string) {
    return this.files.signedUrl(key, { expiresIn: LINK_TTL });
  }

  private discard(key: string): void {
    void this.files.delete(key).catch((error: unknown) => {
      this.logger.warn(`Couldn't delete stored file ${key}: ${(error as Error).message}`);
    });
  }
}
