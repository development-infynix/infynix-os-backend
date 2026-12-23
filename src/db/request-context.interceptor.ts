import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import type { AuthUser } from '../users/user.types.js';
import { requestContext } from './request-context.js';

/** Runs each HTTP handler inside `requestContext`, holding the signed-in person (set by the auth guard, which runs first). */
@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const userId = context.switchToHttp().getRequest<{ user?: AuthUser }>().user?.id ?? null;
    return new Observable((subscriber) =>
      requestContext.run({ userId }, () => next.handle().subscribe(subscriber)),
    );
  }
}
