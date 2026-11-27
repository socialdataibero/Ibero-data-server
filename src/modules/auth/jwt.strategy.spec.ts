import { ConfigService } from '@nestjs/config';
import { JwtStrategy } from './jwt.strategy.js';

const user = { id: 'u1', email: 'u1@example.test', fullName: 'User One', isSysadmin: false, tokenVersion: 0 };

function strategy() {
  const authService = { validateUser: vi.fn(async () => user) };
  return new JwtStrategy(authService as any, new ConfigService({ JWT_SECRET: 'test-secret' }));
}

describe('JwtStrategy', () => {
  it('accepts a normal session token', async () => {
    await expect(strategy().validate({ sub: 'u1', email: user.email, isSysadmin: false, ver: 0 })).resolves.toEqual(user);
  });

  it.each(['vistrace_publish', 'vistrace_download', 'vistrace_session'])('rejects a %s token', async (purpose) => {
    await expect(strategy().validate({ sub: 'u1', email: user.email, isSysadmin: false, ver: 0, purpose })).rejects.toMatchObject({
      response: { code: 'invalid_token' },
    });
  });
});
