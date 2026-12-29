import { randomBytes, randomInt } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import ts from 'typescript';
import * as z from 'zod/mini';

import { LIMITS } from '../src/constants';
import {
  invalid,
  parseFreeNodes,
  parseInvitations,
  parseJson,
  record,
  type Account,
} from '../src/contract';

const maxHostLength = 253;
const namespaceMin = 10_000_000;
const namespaceLimit = 100_000_000;
const input = 'gateway.private.json';
const target = 'wrangler.private.jsonc';
const root = '.wrangler';
const folder = join(root, 'pilot');
const hostname = z
  .string()
  .check(
    z.maxLength(maxHostLength),
    z.regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
  );
const optionalService = z.optional(
  z.string().check(z.regex(/^[a-z][a-z0-9-]{0,60}[a-z0-9]$/u)),
);
const deployment = z.strictObject({
  name: z.string().check(z.regex(/^[a-z][a-z0-9-]{0,60}[a-z0-9]$/)),
  databaseId: z.uuid(),
  analyticsService: optionalService,
  analyticsQueue: optionalService,
  grantService: optionalService,
  consoleHost: hostname,
  apiHost: hostname,
  accounts: z.array(
    z.strictObject({
      login: z.string(),
      id: z.string(),
      managedOnly: z.optional(z.literal(true)),
    }),
  ),
  sellers: z.optional(z.array(z.unknown())),
  welcome: z.optional(z.boolean()),
});
type Plan = z.infer<typeof deployment>;
function secret() {
  return randomBytes(LIMITS.secret).toString('hex');
}
function save(path: string, value: string) {
  writeFileSync(path, value + '\n', { flag: 'wx', mode: 0o600 });
}
function template() {
  const path = new URL('../wrangler.jsonc', import.meta.url);
  const parsed = ts.parseConfigFileTextToJson(
    path.pathname,
    readFileSync(path, 'utf8'),
  );
  const raw: unknown = parsed.config;
  if (parsed.error || !record(raw)) return invalid();
  return raw;
}
function worker(plan: Plan) {
  const { name, databaseId, consoleHost, apiHost, analyticsService } = plan;
  if ((plan.grantService || plan.analyticsQueue) && !analyticsService)
    return invalid();
  const defaults = template();
  const databases = defaults.d1_databases;
  const limits = defaults.ratelimits;
  if (
    !Array.isArray(databases) ||
    !record(databases[0]) ||
    !Array.isArray(limits) ||
    !record(limits[0]) ||
    !record(defaults.vars)
  )
    return invalid();
  const first = randomInt(namespaceMin, namespaceLimit - limits.length);
  return {
    ...defaults,
    name,
    d1_databases: [
      { ...databases[0], database_name: name, database_id: databaseId },
    ],
    ratelimits: limits.map((limit: unknown, i: number) => {
      if (!record(limit)) return invalid();
      return { ...limit, namespace_id: String(first + i) };
    }),
    ...(plan.analyticsQueue && {
      queues: {
        producers: [{ binding: 'ANALYTICS_QUEUE', queue: plan.analyticsQueue }],
        consumers: [
          {
            queue: plan.analyticsQueue,
            max_batch_size: 1,
            max_concurrency: 1,
            max_retries: 3,
          },
        ],
      },
    }),
    ...(analyticsService && {
      services: [
        {
          binding: 'ANALYTICS_EVENTS',
          entrypoint: 'BrowserEvents',
          service: analyticsService,
        },
        {
          binding: 'ANALYTICS_FACTS',
          entrypoint: 'ServerFacts',
          service: analyticsService,
        },
        ...(plan.grantService
          ? [
              {
                binding: 'GRANT_ATTRIBUTION',
                entrypoint: 'GrantAttribution',
                service: plan.grantService,
              },
            ]
          : []),
      ],
    }),
    vars: {
      ...defaults.vars,
      ORIGIN: 'https://' + consoleHost,
      API_ORIGIN: 'https://' + apiHost,
    },
    routes: [...new Set([consoleHost, apiHost])].map((pattern) => ({
      pattern,
      custom_domain: true,
    })),
  };
}
const service = (id: string) => 'buyer-' + id;
function compose(name: string, accounts: Account[]) {
  const services = accounts.map(({ id }) => [
    service(id),
    {
      image: 'gyblos-gateway-host:local',
      pull_policy: 'never',
      init: true,
      restart: 'unless-stopped',
      env_file: ['./' + service(id) + '.env'],
      volumes: [service(id) + ':/data'],
      read_only: true,
      tmpfs: ['/tmp:rw,nosuid,nodev,noexec,mode=1777,size=32m'],
      cap_drop: ['ALL'],
      security_opt: ['no-new-privileges:true'],
      pids_limit: 220,
      mem_limit: '768m',
      cpus: 1,
      stop_grace_period: '40s',
      logging: {
        driver: 'json-file',
        options: { 'max-size': '3m', 'max-file': '2' },
      },
    },
  ]);
  return {
    name,
    services: Object.fromEntries(services),
    volumes: Object.fromEntries(accounts.map(({ id }) => [service(id), {}])),
  };
}
function init() {
  if (existsSync(target) || existsSync(folder)) {
    process.stderr.write(
      'Existing configuration. Keep the original files and follow the upgrade guide.\n',
    );
    process.exitCode = 1;
    return;
  }
  const plan = deployment.parse(parseJson(readFileSync(input, 'utf8')));
  const invitations = parseInvitations(
    JSON.stringify(
      plan.accounts.map((row) =>
        row.managedOnly ? row : { ...row, secret: secret() },
      ),
    ),
  );
  const accounts = invitations.filter((row) => 'secret' in row);
  if (
    accounts.length &&
    (plan.sellers === undefined || plan.welcome === undefined)
  )
    return invalid();
  const sellers = parseFreeNodes(JSON.stringify(plan.sellers ?? []));
  const configuration = worker(plan);
  const settings = {
    AUTH_SECRET: secret(),
    BYOK_MASTER: randomBytes(LIMITS.secret).toString('base64'),
    ACCOUNTS: JSON.stringify(invitations),
  };
  if (Buffer.byteLength(settings.ACCOUNTS) > LIMITS.console) return invalid();
  if (!existsSync(root)) mkdirSync(root, { mode: 0o700 });
  if (!lstatSync(root).isDirectory()) return invalid();
  mkdirSync(folder, { mode: 0o700 });
  save(join(folder, 'secrets.json'), JSON.stringify(settings));
  for (const user of accounts) {
    save(
      join(folder, service(user.id) + '.env'),
      [
        'GATEWAY_ACCOUNT=' + user.id,
        'GATEWAY_TOKEN=' + user.secret,
        'GATEWAY_ORIGIN=' + configuration.vars.ORIGIN,
        'GATEWAY_FREE_NODES=' + JSON.stringify(sellers),
        'GATEWAY_WELCOME=' + (plan.welcome ? '1' : '0'),
      ].join('\n'),
    );
  }
  if (accounts.length)
    save(
      join(folder, 'compose.json'),
      JSON.stringify(compose(plan.name, accounts), null, 2),
    );
  save(target, JSON.stringify(configuration, null, 2));
  process.stdout.write(
    'Created local settings. Store an encrypted backup of .wrangler/pilot and wrangler.private.jsonc. Nothing was deployed.\n',
  );
}
if (import.meta.main) {
  try {
    init();
  } catch {
    process.stderr.write(
      'Setup failed. Check gateway.private.json, output permissions and the installation guide.\n',
    );
    process.exitCode = 1;
  }
}
