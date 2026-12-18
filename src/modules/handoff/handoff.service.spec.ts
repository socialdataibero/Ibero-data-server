import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { HandoffService } from './handoff.service.js';

const user = { id: 'u1', email: 'u1@example.test', fullName: 'User One', isSysadmin: false, tokenVersion: 2, mustChangePassword: false };
const context = { organizationId: 'org-1', organizationName: 'Org', datasetId: 'd1', datasetTitle: 'Dataset' };

function makeService(activeVersion = 2) {
  const config = new ConfigService({ API_BASE_URL: 'http://api.test', VISTRACE_URL: 'http://vistrace.test' });
  const authService = {
    validateUser: async (payload: { sub: string; ver?: number }) =>
      payload.sub === user.id && payload.ver === activeVersion ? user : null,
  };
  return new HandoffService(new JwtService({ secret: 'test-secret' }), config, authService as any);
}

function payloadOf(service: HandoffService, url: string) {
  return service.consume(new URL(url).searchParams.get('handoff')!);
}

describe('HandoffService publish token (SDI-134)', () => {
  it('gives ADMIN and EDITOR users a token to save back to Ibero Data', () => {
    const service = makeService();
    const url = service.buildResourceHandoffUrl(user, 'http://api.test/file', 'file.parquet', { ...context, canPublish: true });
    expect(payloadOf(service, url)?.ibero).toMatchObject({ canPublish: true, publishToken: expect.any(String) });
  });

  it('lets a member open vistrace without a token to save', () => {
    const service = makeService();
    const url = service.buildResourceHandoffUrl(user, 'http://api.test/file', 'file.parquet', { ...context, canPublish: false });
    const ibero = payloadOf(service, url)?.ibero;
    expect(ibero).toMatchObject({ canPublish: false, datasetId: 'd1' });
    expect(ibero?.publishToken).toBeUndefined();
  });
});

describe('HandoffService session version', () => {
  it('signs the download and publish tokens with the user token version', () => {
    const service = makeService();
    const jwt = new JwtService({ secret: 'test-secret' });
    expect(jwt.decode(service.createDownloadToken(user)).ver).toBe(2);
    const url = service.buildResourceHandoffUrl(user, 'http://api.test/file', 'file.parquet', { ...context, canPublish: true });
    const publishToken = payloadOf(service, url)?.ibero?.publishToken as string;
    expect(jwt.decode(publishToken).ver).toBe(2);
  });
});

describe('HandoffService vistrace session check', () => {
  it('hands out a session token that stays active while the account does', async () => {
    const service = makeService();
    const url = service.buildResourceHandoffUrl(user, 'http://api.test/file', 'file.parquet', { ...context, canPublish: false });
    const sessionToken = payloadOf(service, url)?.sessionToken as string;
    expect(await service.isSessionActive(sessionToken)).toBe(true);
  });

  it('reports the session as revoked once the token version changes', async () => {
    const issuer = makeService();
    const url = issuer.buildResourceHandoffUrl(user, 'http://api.test/file', 'file.parquet', { ...context, canPublish: false });
    const sessionToken = payloadOf(issuer, url)?.sessionToken as string;
    expect(await makeService(3).isSessionActive(sessionToken)).toBe(false);
  });

  it('does not accept download tokens as session tokens', async () => {
    const service = makeService();
    expect(await service.isSessionActive(service.createDownloadToken(user))).toBe(false);
  });

  it('gives public visitors no session token', () => {
    const service = makeService();
    const visitor = { ...user, email: 'visitor-1@public.ibero-data' };
    const url = service.buildResourceHandoffUrl(visitor, 'http://api.test/file', 'file.parquet', { ...context, canPublish: false });
    expect(payloadOf(service, url)?.sessionToken).toBeUndefined();
  });
});
