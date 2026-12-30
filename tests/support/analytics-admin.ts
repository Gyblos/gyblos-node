import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

import { createAdmin } from '@gyblos/analytics-admin/worker';

export async function operator() {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const issuer = 'https://synthetic.cloudflareaccess.com';
  const origin = 'https://reports.example';
  const token = await new SignJWT({ type: 'app' })
    .setSubject('analytics-test')
    .setIssuer(issuer)
    .setAudience('pilot')
    .setIssuedAt()
    .setExpirationTime('5m')
    .setProtectedHeader({ alg: 'RS256' })
    .sign(privateKey);
  const keys = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
  const app = createAdmin(() => keys);
  return function view(
    path: string,
    report: (days: number) => Promise<unknown>,
    network?: (days: number) => Promise<unknown>,
    welcome?: () => Promise<unknown>,
  ) {
    return app.fetch(
      new Request(origin + path, {
        headers: { 'Cf-Access-Jwt-Assertion': token },
      }),
      {
        ADMIN_ENABLED: '1',
        ACCESS_ISSUER: issuer,
        ADMIN_ORIGIN: origin,
        ACCESS_AUDIENCE: 'pilot',
        ADMIN_READERS: '{"analytics-test":"reader-12"}',
        REPORTS: { read: async (_reader: string, days = 7) => report(days) },
        GATEWAY: network ? { read: (days = 7) => network(days) } : undefined,
        GRANTS: welcome ? { read: welcome } : undefined,
      },
    );
  };
}
