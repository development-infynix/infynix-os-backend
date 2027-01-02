import { Policy } from '@nestjs/authorization';
import type { Actor } from '../tenancy/tenancy.types.js';

/** Everyone signed in has an inbox: it's personal, not a menu (D2). The queries limit it to their own rows. */
@Policy()
export class NotificationsPolicy {
  use(a: Actor | null): boolean {
    return a !== null;
  }
}
