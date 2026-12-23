import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { TenantTx } from '../db/tenant-db.js';

export interface OrganisationLogo {
  key: string;
  name: string;
  size: number;
  contentType: string;
}

export interface OrganisationRow {
  gstin: string | null;
  docPrefix: string | null;
  address: string | null;
  pinCode: string | null;
  stateCode: string;
  logo: OrganisationLogo | null;
  updatedAt: string | null;
}

export type OrganisationFields = Pick<OrganisationRow, 'gstin' | 'docPrefix' | 'address' | 'pinCode' | 'stateCode'>;

const columns = sql`
  gstin, doc_prefix as "docPrefix", address, pin_code as "pinCode", state_code as "stateCode",
  logo_key as "logoKey", logo_name as "logoName", logo_size as "logoSize",
  logo_content_type as "logoContentType",
  to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt"`;

type Raw = Omit<OrganisationRow, 'logo'> & {
  logoKey: string | null;
  logoName: string | null;
  logoSize: number | null;
  logoContentType: string | null;
};

const toRow = ({ logoKey, logoName, logoSize, logoContentType, ...rest }: Raw): OrganisationRow => ({
  ...rest,
  logo: logoKey ? { key: logoKey, name: logoName!, size: logoSize!, contentType: logoContentType! } : null,
});

/** The company's organisation_settings row: one per company, created on first save. */
@Injectable()
export class OrganisationRepository {
  async find(tx: TenantTx): Promise<OrganisationRow | null> {
    const result = await tx.execute<Raw>(sql`select ${columns} from organisation_settings`);
    return result.rows[0] ? toRow(result.rows[0]) : null;
  }

  /** Saves the fields in one statement. */
  async save(tx: TenantTx, tenantId: string, userId: string, f: OrganisationFields): Promise<OrganisationRow> {
    const result = await tx.execute<Raw>(sql`
      insert into organisation_settings (tenant_id, gstin, doc_prefix, address, pin_code, state_code, updated_by)
      values (${tenantId}::uuid, ${f.gstin}, ${f.docPrefix}, ${f.address}, ${f.pinCode}, ${f.stateCode}, ${userId}::uuid)
      on conflict (tenant_id) do update set
        gstin = excluded.gstin, doc_prefix = excluded.doc_prefix, address = excluded.address,
        pin_code = excluded.pin_code, state_code = excluded.state_code,
        updated_by = excluded.updated_by, updated_at = now()
      returning ${columns}`);
    return toRow(result.rows[0]);
  }

  /**
   * Sets or clears the logo and returns the previous key (to delete from
   * storage) with the saved row, in one statement.
   */
  async setLogo(
    tx: TenantTx,
    tenantId: string,
    userId: string,
    logo: OrganisationLogo | null,
  ): Promise<{ row: OrganisationRow; previousKey: string | null }> {
    const result = await tx.execute<Raw & { previousKey: string | null }>(sql`
      with old as (select logo_key from organisation_settings),
      saved as (
        insert into organisation_settings (tenant_id, logo_key, logo_name, logo_size, logo_content_type, updated_by)
        values (${tenantId}::uuid, ${logo?.key ?? null}, ${logo?.name ?? null}, ${logo?.size ?? null}::int,
                ${logo?.contentType ?? null}, ${userId}::uuid)
        on conflict (tenant_id) do update set
          logo_key = excluded.logo_key, logo_name = excluded.logo_name, logo_size = excluded.logo_size,
          logo_content_type = excluded.logo_content_type, updated_by = excluded.updated_by, updated_at = now()
        returning *
      )
      select ${columns}, (select logo_key from old) as "previousKey" from saved`);
    const { previousKey, ...raw } = result.rows[0];
    return { row: toRow(raw), previousKey };
  }
}
