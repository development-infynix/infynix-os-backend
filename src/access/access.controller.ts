import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentActor } from '../tenancy/actor.resolver.js';
import { TenantPolicy } from '../tenancy/tenant.policy.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { AccessService } from './access.service.js';
import { SetRoleAccessDto } from './dto/access.dto.js';

/**
 * Role permissions for Admin › Users › Roles (docs/role-permissions.md).
 * Only the Owner reads or changes them.
 */
@Controller('roles')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  /** The Owner, Manager and Staff cards, with the catalogue to pick from. */
  @Get()
  @Can(TenantPolicy, 'administer')
  roles(@CurrentActor() actor: Actor) {
    return this.access.roles(actor);
  }

  /** Replaces a role's permissions with `keys`. Everyone with the role sees it on their next request. */
  @Put(':role')
  @Can(TenantPolicy, 'administer')
  setRole(@CurrentActor() actor: Actor, @Param('role') role: string, @Body() dto: SetRoleAccessDto) {
    return this.access.setRole(actor, role, dto.keys);
  }
}
