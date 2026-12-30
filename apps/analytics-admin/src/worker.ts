import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

import { page } from './page';
import { filters, gateway, grants, parseReport, RULES } from './report';

interface Config {
  ADMIN_ENABLED?: string;
  ADMIN_ORIGIN?: string;
  ACCESS_ISSUER?: string;
  ACCESS_AUDIENCE?: string;
  ADMIN_READERS?: string;
  GATEWAY?: { read: (days: number) => Promise<unknown> };
  GRANTS?: { read: () => Promise<unknown> };
  REPORTS: { read: (operator: string, days: number) => Promise<unknown> };
}
const headers = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'private, no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
};
function remote() {
  let cached: { issuer: string; keys: JWTVerifyGetKey } | undefined;
  return (issuer: string) => {
    if (cached?.issuer !== issuer)
      cached = {
        issuer,
        keys: createRemoteJWKSet(new URL(issuer + '/cdn-cgi/access/certs')),
      };
    return cached.keys;
  };
}
async function authorize(
  request: Request,
  bindings: Config,
  keys: (issuer: string) => JWTVerifyGetKey,
) {
  const url = new URL(request.url);
  const issuer = bindings.ACCESS_ISSUER;
  const audience = bindings.ACCESS_AUDIENCE;
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (
    bindings.ADMIN_ENABLED !== RULES.enabled ||
    request.method !== 'GET' ||
    url.protocol !== 'https:' ||
    url.origin !== bindings.ADMIN_ORIGIN ||
    url.pathname !== '/' ||
    !filters(url) ||
    !issuer ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/u.test(issuer) ||
    !audience ||
    !token ||
    !bindings.ADMIN_READERS
  )
    return;
  const { payload } = await jwtVerify(token, keys(issuer), {
    issuer,
    audience,
    algorithms: ['RS256'],
    requiredClaims: ['exp', 'iat', 'sub'],
  });
  if (payload.type !== 'app' || !payload.sub) return;
  const readers: unknown = JSON.parse(bindings.ADMIN_READERS);
  if (
    !readers ||
    typeof readers !== 'object' ||
    Array.isArray(readers) ||
    !Object.hasOwn(readers, payload.sub)
  )
    return;
  const role: unknown = Reflect.get(readers, payload.sub);
  if (
    typeof role === 'string' &&
    /^reader-[0-9]{2,6}$/u.test(role) &&
    new Set(Object.values(readers)).size === Object.keys(readers).length
  )
    return role;
}
export function createAdmin(keys: (issuer: string) => JWTVerifyGetKey) {
  return {
    async fetch(request: Request, bindings: Config) {
      const operator = await authorize(request, bindings, keys).catch(
        () => undefined,
      );
      const filter = filters(new URL(request.url));
      if (!operator || !filter)
        return new Response(null, { status: RULES.denied, headers });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error()), RULES.timeout);
        });
        const data = await Promise.race([
          bindings.REPORTS.read(operator, filter.days),
          timeout,
        ]);
        const now = Date.now();
        const report = parseReport(data, now);
        if ((report.period?.days ?? RULES.week) !== filter.days) throw Error();
        const [network, welcome] = await Promise.all([
          Promise.resolve()
            .then(() =>
              Promise.race([bindings.GATEWAY?.read(filter.days), timeout]),
            )
            .then((value) => gateway.parse(value))
            .catch(() => null),
          Promise.resolve()
            .then(() => Promise.race([bindings.GRANTS?.read(), timeout]))
            .then((value) => grants.parse(value))
            .catch(() => null),
        ]);
        return new Response(
          page(
            report,
            now,
            {
              network:
                network &&
                network.asOf <= Date.now() &&
                (network.days ?? RULES.week) === filter.days
                  ? network
                  : null,
              welcome: welcome && welcome.asOf <= Date.now() ? welcome : null,
            },
            filter,
          ),
          {
            headers,
          },
        );
      } catch {
        return new Response(
          'Report unavailable. Check collection and source health.',
          { status: RULES.outage, headers },
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
export default createAdmin(remote());
