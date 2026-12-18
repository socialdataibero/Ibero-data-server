import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service.js';

vi.mock('bcrypt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bcrypt')>();
  return { ...actual, compare: vi.fn(actual.compare) };
});

describe('AuthService.login', () => {
  it('compares a hash and returns the same error for unknown, inactive, and incorrect credentials', async () => {
    const hash = await bcrypt.hash('correct-password', 4);
    const prisma = { user: { findUnique: vi.fn(), findMany: vi.fn() } };
    const service = new AuthService(prisma as any, {} as any);
    const compare = vi.mocked(bcrypt.compare);
    const responses = [];
    for (const user of [null, { passwordHash: hash, isActive: true }, { passwordHash: hash, isActive: false }]) {
      prisma.user.findMany.mockResolvedValueOnce((user ? [{ id: 'u1', email: 'a@example.com' }] : []) as never);
      if (user) prisma.user.findUnique.mockResolvedValueOnce(user as never);
      try { await service.login({ email: 'a@example.com', password: 'wrong' }); } catch (error: any) { responses.push(error.getResponse()); }
    }
    expect(compare).toHaveBeenCalledTimes(3);
    expect(responses).toEqual(Array(3).fill({ code: 'invalid_credentials', message: 'Invalid email or password.' }));
    compare.mockClear();
  });

  it('finds the account whatever the case of the email', async () => {
    const hash = await bcrypt.hash('correct-password', 4);
    const user = { id: 'u1', email: 'ana@example.com', passwordHash: hash, isActive: true, isSysadmin: false, tokenVersion: 0 };
    const prisma = { user: { findMany: vi.fn(async () => [{ id: 'u1', email: user.email }]), findUnique: vi.fn(async () => user) } };
    const jwt = { sign: vi.fn(() => 'token') };
    const service = new AuthService(prisma as any, jwt as any);
    await expect(service.login({ email: ' Ana@Example.com ', password: 'correct-password' })).resolves.toEqual({ accessToken: 'token' });
    expect(prisma.user.findMany.mock.calls[0]).toMatchObject([{ where: { email: { equals: 'Ana@Example.com', mode: 'insensitive' } } }]);
  });
});
