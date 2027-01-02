import { sql, type SQL } from 'drizzle-orm';
import { accessItems, roleAccess } from '../db/schema.js';

/** The roles whose permissions the Owner edits. The Owner holds everything and is never stored. */
export const EDITABLE_ROLES = ['manager', 'staff'] as const;
export type EditableRole = (typeof EDITABLE_ROLES)[number];

export const isEditableRole = (role: string): role is EditableRole =>
  (EDITABLE_ROLES as readonly string[]).includes(role);

/**
 * The actions each role starts with, in a new company and on the release day
 * of role permissions (docs/role-permissions.md, section 4). Both roles also
 * start with every active menu. Mirrored in the migration that backfilled
 * existing companies.
 */
export const DEFAULT_ROLE_ACTIONS: Record<EditableRole, readonly string[]> = {
  manager: [
    'crm.add',
    'crm.actions',
    'crm.pipelines',
    'crm.stages',
    'crm.assign',
    'crm.transfer',
    'crm.delete',
    'crm.payment_rules',
    'clients.add',
    'clients.import',
    'clients.delete',
    'clients.select',
    'companies.add',
    'companies.import',
    'companies.delete',
    'companies.select',
    'calendar.task',
    'calendar.meeting',
    'calendar.announcement',
    'calendar.followup',
    'reports.post',
    'reports.view_staff',
    'payments.record',
    'payments.void',
    'proposals.create',
    'proposals.send',
    'proposals.archive',
  ],
  staff: ['crm.add', 'crm.delete', 'clients.add', 'clients.import', 'clients.delete', 'clients.select', 'companies.add', 'companies.import', 'companies.delete', 'companies.select', 'calendar.task', 'calendar.meeting', 'calendar.followup', 'reports.post', 'payments.record', 'proposals.create'],
};

const textArray = (values: readonly string[]) =>
  values.length
    ? sql`array[${sql.join(
        values.map((value) => sql`${value}`),
        sql`, `,
      )}]::text[]`
    : sql`'{}'::text[]`;

/**
 * Gives a company's Manager and Staff roles their starting permissions: every
 * active menu plus DEFAULT_ROLE_ACTIONS. Rows already there are kept.
 */
export const seedRoleDefaults = (tenantId: string): SQL => sql`
  insert into ${roleAccess} (tenant_id, role, access_item_id)
  select ${tenantId}, r.role::member_role, ai.id
    from ${accessItems} ai
   cross join (values ('manager'), ('staff')) as r(role)
   where ai.is_active
     and (
       ai.kind = 'menu'
       or (r.role = 'manager' and ai.key = any(${textArray(DEFAULT_ROLE_ACTIONS.manager)}))
       or (r.role = 'staff' and ai.key = any(${textArray(DEFAULT_ROLE_ACTIONS.staff)}))
     )
  on conflict do nothing
`;

/**
 * Whether the person in `user` (a users row alias) holds `key`: the Owner
 * always, anyone else through their role in their company. For SQL that picks
 * people, such as who can own deals or be invited to a meeting.
 */
export const roleHasKey = (user: SQL, key: string): SQL => sql`(
  ${user}.role = 'owner'
  or exists (
    select 1 from ${roleAccess} ra
      join ${accessItems} ai on ai.id = ra.access_item_id
     where ra.tenant_id = ${user}.tenant_id
       and ra.role = ${user}.role
       and ai.key = ${key}
       and ai.is_active
  )
)`;

/**
 * Actions that need another action besides their menu: the Actions-tab cards
 * only make sense when the role can see the Actions tab. CrmPolicy checks the
 * same pair, and the role drawer turns them on and off together.
 */
export const ACTION_NEEDS: Readonly<Record<string, string>> = {
  'crm.pipelines': 'crm.actions',
  'crm.stages': 'crm.actions',
  'crm.assign': 'crm.actions',
  'crm.transfer': 'crm.actions',
};

/**
 * Permissions offered to some roles only; the role drawer hides them for the
 * rest and saving one for another role is refused. View staff reports means
 * nothing for Staff, who are the ones being viewed.
 */
export const ONLY_FOR_ROLES: Readonly<Record<string, readonly EditableRole[]>> = {
  'reports.view_staff': ['manager'],
};

export const offeredTo = (key: string, role: EditableRole): boolean =>
  ONLY_FOR_ROLES[key]?.includes(role) ?? true;
