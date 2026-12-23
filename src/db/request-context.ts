import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Who the current request is for. `TenantDb.run` copies the user id into
 * `app.user_id`, so database triggers (deal history) can record the actor
 * without every query passing it along. Empty for work no person started.
 */
export const requestContext = new AsyncLocalStorage<{ userId: string | null }>();

export const currentUserId = (): string | null => requestContext.getStore()?.userId ?? null;
