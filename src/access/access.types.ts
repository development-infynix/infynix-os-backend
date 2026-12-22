import type { ACCESS_KINDS } from '../db/schema.js';
import type { MemberRole } from '../tenancy/tenancy.types.js';

export type AccessKind = (typeof ACCESS_KINDS)[number];

/** One permission: a sidebar menu, or an action inside one (`parentKey`). */
export interface AccessItem {
  id: string;
  key: string;
  label: string;
  kind: AccessKind;
  /** For an action, the menu it belongs to; null for menus. */
  parentKey: string | null;
  sortOrder: number;
  isActive: boolean;
}

/** One role card on Admin › Users › Roles. */
export interface RoleSummary {
  role: MemberRole;
  /** The role's permissions; every active key for the Owner. */
  keys: string[];
  memberCount: number;
  /** The Owner's card: everything, can't be changed. */
  locked: boolean;
}

/** What the Roles tab needs: the three cards and the catalogue to pick from. */
export interface RolesResponse {
  roles: RoleSummary[];
  /** `onlyFor`: the roles a permission is offered to; null for every role. */
  items: (AccessItem & { onlyFor: readonly string[] | null })[];
}
