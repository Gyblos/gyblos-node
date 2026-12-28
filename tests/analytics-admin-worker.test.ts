import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

void test('workerd renders an Access-protected read with a local public key service and fixed RPC source', async (t) => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  const issuer = 'https://example.cloudflareaccess.com';
  const origin = 'https://reports.example';
  const token = await new SignJWT({ type: 'app' })
    .setSubject('operator')
    .setIssuer(issuer)
    .setAudience('pilot')
    .setIssuedAt()
    .setExpirationTime('5m')
    .setProtectedHeader({ alg: 'RS256' })
    .sign(privateKey);
  const bundle = await build({
    entryPoints: [
      fileURLToPath(import.meta.resolve('@gyblos/analytics-admin/worker')),
    ],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    jsx: 'automatic',
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const file = bundle.outputFiles[0];
  assert.ok(file);
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      host: '127.0.0.1',
      workers: [
        {
          name: 'admin',
          modules: true,
          script: file.text,
          compatibilityDate: '2026-12-22',
          compatibilityFlags: ['nodejs_compat'],
          bindings: {
            ADMIN_ENABLED: '1',
            ACCESS_ISSUER: issuer,
            ADMIN_ORIGIN: origin,
            ACCESS_AUDIENCE: 'pilot',
            ADMIN_READERS: '{"operator":"reader-01"}',
          },
          outboundService: async (request) => {
            assert.equal(request.url, issuer + '/cdn-cgi/access/certs');
            return Response.json({ keys: [jwk] });
          },
          serviceBindings: {
            REPORTS: { name: 'source', entrypoint: 'OperatorReports' },
          },
        },
        {
          name: 'source',
          modules: true,
          compatibilityDate: '2026-10-01',
          script: `import {WorkerEntrypoint} from 'cloudflare:workers'
export class OperatorReports extends WorkerEntrypoint {
 read(role){if(role!=='reader-01')throw Error()
 return {through:0,cohorts:[],active:null,events:[],loginClicks:null}}
}`,
        },
      ],
    }),
  );
  t.after(() => runtime.dispose());
  const result = await runtime.dispatchFetch(origin, {
    headers: { 'Cf-Access-Jwt-Assertion': token },
  });
  assert.equal(result.status, 200);
  assert.match(await result.text(), /Stale report/);
});
