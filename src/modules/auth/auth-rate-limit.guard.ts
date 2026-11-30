import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import type { Request } from 'express';

const WINDOW_MS = 15 * 60 * 1000;
/** Per IP + email: stops guessing one account's password. */
const PAIR_LIMIT = 10;
/** Per IP: stops rotating emails, but high enough for an office behind one public IP. */
const IP_LIMIT = 100;

@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  private readonly attempts = new Map<string, { count: number; expires: number }>();

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request & { user?: { email?: string } }>();
    const now = Date.now();
    for (const [key, entry] of this.attempts) if (entry.expires <= now) this.attempts.delete(key);
    const ip = request.ip ?? request.socket.remoteAddress ?? 'unknown';
    const email = typeof request.body?.email === 'string' ? request.body.email.trim().toLowerCase() : request.user?.email?.toLowerCase();
    // Limit the IP as well as the pair so rotating email addresses cannot bypass the limit.
    const keys: Array<[string, number]> = [
      [`ip:${ip}`, IP_LIMIT],
      ...(email ? [[`pair:${JSON.stringify([ip, email])}`, PAIR_LIMIT] as [string, number]] : []),
    ];
    if (keys.some(([key, limit]) => (this.attempts.get(key)?.count ?? 0) >= limit)) {
      throw new HttpException({ code: 'rate_limited', message: 'Too many attempts. Please try again later.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    for (const [key] of keys) {
      const entry = this.attempts.get(key);
      if (entry) entry.count++;
      else this.attempts.set(key, { count: 1, expires: now + WINDOW_MS });
    }
    return true;
  }
}
