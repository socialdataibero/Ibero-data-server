import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service.js';

vi.mock('bcrypt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bcrypt')>();
  return { ...actual, compare: vi.fn(actual.compare) };
});

describe('AuthService.login', () => {
  it('compares a hash and returns the same error for unknown, inactive, and incorrect credentials', async () => {
    const hash = await bcrypt.hash('correct-password', 4);
    const prisma = { user: { findUnique: vi.fn() } };
    const service = new AuthService(prisma as any, {} as any);
    const compare = vi.mocked(bcrypt.compare);
    const responses = [];
    for (const user of [null, { passwordHash: hash, isActive: true }, { passwordHash: hash, isActive: false }]) {
      prisma.user.findUnique.mockResolvedValueOnce(user as never);
      try { await service.login({ email: 'a@example.com', password: 'wrong' }); } catch (error: any) { responses.push(error.getResponse()); }
    }
    expect(compare).toHaveBeenCalledTimes(3);
    expect(responses).toEqual(Array(3).fill({ code: 'invalid_credentials', message: 'Invalid email or password.' }));
    compare.mockClear();
  });
});
