import { describe, expect, it } from 'vitest';
import { SyncClient, SyncError, UNAVAILABLE } from '../src/sync/client';

describe('the sync client without a sync server', () => {
  it('says the server is not available when its name does not resolve, quickly and without throwing anything else', async () => {
    // .invalid never resolves (RFC 6761), like an address whose DNS record is not set up yet.
    const client = new SyncClient('https://sync.invalid', 'token');
    const started = Date.now();
    for (const call of [() => client.prelogin('ana@example.com'), () => client.status(), () => client.logout()]) {
      const err = await call().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SyncError);
      expect(err).toMatchObject({ code: 'unavailable', message: UNAVAILABLE });
    }
    expect(Date.now() - started).toBeLessThan(20_000);
  });
});
