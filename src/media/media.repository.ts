import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { MediaFolder, MediaKind } from '../db/schema.js';
import type { TenantTx } from '../db/tenant-db.js';
import type { Actor } from '../tenancy/tenancy.types.js';

export interface MediaRow {
  id: string;
  folder: MediaFolder;
  kind: MediaKind;
  name: string;
  key: string;
  thumbKey: string | null;
  size: number | null;
  width: number | null;
  height: number | null;
  uploadedBy: string | null;
  createdAt: string;
}

export interface NewMedia {
  tenantId: string;
  userId: string;
  folder: MediaFolder;
  name: string;
  key: string;
  thumbKey: string | null;
  size: number;
  contentType: string;
  width: number | null;
  height: number | null;
}

const columns = sql`
  id, folder, kind, name, file_key as "key", thumb_key as "thumbKey", size, width, height,
  uploaded_by as "uploadedBy", created_at as "createdAt"`;

/** Seals and signatures are only used through Organisation, never as plain images. */
const PLAIN = sql`kind in ('image', 'logo')`;

/**
 * Which files this person sees. Today: everyone who can open Media sees all of
 * the company's. Per-person or per-folder rules go here and nowhere else.
 */
function visibleTo(_actor: Actor): SQL {
  return sql`true`;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');

@Injectable()
export class MediaRepository {
  async list(
    tx: TenantTx,
    actor: Actor,
    filters: { folder?: MediaFolder; q?: string },
    page: number,
    pageSize: number,
  ): Promise<{ items: MediaRow[]; hasMore: boolean }> {
    const result = await tx.execute<MediaRow & Record<string, unknown>>(sql`
      select ${columns} from media_files
       where archived_at is null and ${PLAIN} and ${visibleTo(actor)}
         ${filters.folder ? sql`and folder = ${filters.folder}` : sql``}
         ${filters.q ? sql`and name ilike ${`%${escapeLike(filters.q)}%`}` : sql``}
       order by created_at desc, id desc
       limit ${pageSize + 1} offset ${(page - 1) * pageSize}`);
    return { items: result.rows.slice(0, pageSize), hasMore: result.rows.length > pageSize };
  }

  async add(tx: TenantTx, file: NewMedia): Promise<MediaRow> {
    const result = await tx.execute<MediaRow & Record<string, unknown>>(sql`
      insert into media_files
        (tenant_id, folder, name, file_key, thumb_key, size, content_type, width, height, uploaded_by)
      values (${file.tenantId}::uuid, ${file.folder}, ${file.name}, ${file.key}, ${file.thumbKey}, ${file.size}::int,
              ${file.contentType}, ${file.width}::int, ${file.height}::int, ${file.userId}::uuid)
      returning ${columns}`);
    return result.rows[0];
  }

  /**
   * Hides a file from Media, or brings it back. The Owner can for any upload,
   * others for their own. False when it isn't there, or isn't theirs.
   */
  async setArchived(tx: TenantTx, actor: Actor, id: string, archived: boolean): Promise<boolean> {
    const result = await tx.execute<{ id: string }>(sql`
      update media_files set archived_at = ${archived ? sql`coalesce(archived_at, now())` : sql`null`}
       where id = ${id}::uuid and folder <> 'organisation' and ${visibleTo(actor)}
         ${actor.user.role === 'owner' ? sql`` : sql`and uploaded_by = ${actor.user.id}::uuid`}
      returning id`);
    return result.rows.length > 0;
  }

  /**
   * Whether every key is one of the company's images (RLS keeps others out), so
   * a document can't point at another company's file or another module's. A
   * replaced logo is refused: its file may be gone.
   */
  async usable(tx: TenantTx, keys: string[]): Promise<boolean> {
    const result = await tx.execute<{ found: number }>(sql`
      select count(*)::int as found from media_files
       where (kind = 'image' or (kind = 'logo' and archived_at is null)) and file_key in (${sql.join(keys.map((key) => sql`${key}`), sql`, `)})`);
    return result.rows[0].found === new Set(keys).size;
  }
}
