import { AuthRateLimitGuard } from './auth-rate-limit.guard.js';

function contextFor(request: { ip: string; body: { email?: string } }) {
  return { switchToHttp: () => ({ getRequest: () => request }) } as any;
}

const rateLimited = expect.objectContaining({ status: 429, response: expect.objectContaining({ code: 'rate_limited' }) });

describe('AuthRateLimitGuard', () => {
  it('limits one email from one IP to 10 attempts and resets after the window', () => {
    vi.useFakeTimers();
    try {
      const guard = new AuthRateLimitGuard();
      const request = { ip: '1.2.3.4', body: { email: 'a@example.com' } };
      for (let i = 0; i < 10; i++) expect(guard.canActivate(contextFor(request))).toBe(true);
      expect(() => guard.canActivate(contextFor(request))).toThrow(rateLimited);
      // Other people behind the same IP (an office) still get in.
      expect(guard.canActivate(contextFor({ ip: '1.2.3.4', body: { email: 'b@example.com' } }))).toBe(true);
      vi.advanceTimersByTime(15 * 60 * 1000);
      expect(guard.canActivate(contextFor(request))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops one IP rotating emails after 100 attempts', () => {
    const guard = new AuthRateLimitGuard();
    for (let i = 0; i < 100; i++) {
      expect(guard.canActivate(contextFor({ ip: '1.2.3.4', body: { email: `u${i}@example.com` } }))).toBe(true);
    }
    expect(() => guard.canActivate(contextFor({ ip: '1.2.3.4', body: { email: 'new@example.com' } }))).toThrow(rateLimited);
    expect(guard.canActivate(contextFor({ ip: '5.6.7.8', body: { email: 'new@example.com' } }))).toBe(true);
  });
});
