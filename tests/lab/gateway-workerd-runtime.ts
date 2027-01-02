import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  convertV4MiniflareOptions,
  Response as EdgeResponse,
  Miniflare,
  type Request as EdgeRequest,
} from 'miniflare';
import ts from 'typescript';
import { unstable_splitSqlQuery } from 'wrangler';

import { record, type Account } from '@gyblos/gateway/contract';
import { WELCOME_OFFER_DIGEST } from '@gyblos/protocol/free-credit';

import { freshSecret, sharedSlot } from '../support/gateway-open';

export const consoleOrigin = 'https://console.example.test';
export const api = 'https://api.example.test/v1/';
const apps = fileURLToPath(new URL('../../apps/', import.meta.url));
const app = join(apps, 'gateway');

async function bundle(root: string) {
  const config = join(app, 'wrangler.jsonc');
  const parsed = ts.parseConfigFileTextToJson(
    config,
    await readFile(config, 'utf8'),
  );
  const values: unknown = parsed.config;
  assert.ok(!parsed.error && record(values) && record(values.vars));
  for (const key of [
    'CREDITS_ENABLED',
    'TOPUPS_ENABLED',
    'OPEN_SIGNUP',
    'STRIPE_ENABLED',
    'PRODUCT_ANALYTICS',
  ])
    assert.equal(values.vars[key], '0');
  const main = values.main;
  assert.ok(typeof main === 'string' && main.endsWith('.ts'));
  const date = values.compatibility_date;
  const options: unknown = values.compatibility_flags;
  assert.ok(typeof date === 'string' && Array.isArray(options));
  const flags: string[] = [];
  for (const item of options) {
    assert.ok(typeof item === 'string');
    flags.push(item);
  }
  const wrangler = dirname(
    createRequire(import.meta.url).resolve('wrangler/package.json'),
  );
  const destination = join(root, 'worker');
  const empty = join(root, 'empty.env');
  await writeFile(empty, '');
  const run = spawnSync(
    process.execPath,
    [
      join(wrangler, 'bin/wrangler.js'),
      'deploy',
      '--dry-run',
      '--env-file',
      empty,
      '--env=',
      '--outdir',
      destination,
    ],
    {
      cwd: app,
      timeout: 120000,
      env: {
        PATH: process.env.PATH,
        HOME: root,
        TMPDIR: root,
        USERPROFILE: root,
        XDG_CONFIG_HOME: root,
        WRANGLER_SEND_METRICS: 'false',
        WRANGLER_WRITE_LOGS: 'false',
      },
    },
  );
  assert.equal(run.status, 0, 'Local Wrangler bundle failed');
  return {
    modules: true as const,
    scriptPath: join(destination, basename(main, '.ts') + '.js'),
    modulesRoot: destination,
    compatibilityDate: date,
    compatibilityFlags: flags,
  };
}

function issuer() {
  const codes = new Map<string, number>();
  const identities = new Map<string, number>();
  const unexpected: string[] = [];
  return {
    code(id: number) {
      const value = freshSecret();
      codes.set(value, id);
      return value;
    },
    async exchange(request: EdgeRequest) {
      if (request.url === 'https://github.com/login/oauth/access_token') {
        const code = new URLSearchParams(await request.text()).get('code');
        assert.ok(code);
        const id = codes.get(code);
        assert.ok(id);
        codes.delete(code);
        const token = freshSecret();
        identities.set('Bearer ' + token, id);
        return EdgeResponse.json({
          access_token: token,
          token_type: 'bearer',
          scope: '',
        });
      }
      if (request.url === 'https://api.github.com/user') {
        const bearer = request.headers.get('authorization');
        assert.ok(bearer);
        const id = identities.get(bearer);
        assert.ok(id);
        identities.delete(bearer);
        return EdgeResponse.json({
          id,
          login: 'fixture-' + id,
          created_at: '2017-07-10T12:00:00Z',
        });
      }
      unexpected.push(request.method);
      return new EdgeResponse(null, { status: 503 });
    },
    check() {
      assert.equal(unexpected.length + codes.size + identities.size, 0);
    },
  };
}

export async function migrate(edge: Miniflare, name: string, binding: string) {
  const db = await edge.getD1Database(binding);
  const dir = join(apps, name, 'migrations');
  const files = (await readdir(dir))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  assert.ok(files.length);
  for (const file of files) {
    const sql = await readFile(join(dir, file), 'utf8');
    const changes = unstable_splitSqlQuery(sql).filter((line) => line.trim());
    await db.batch(changes.map((change) => db.prepare(change)));
  }
  assert.deepEqual(
    (await db.prepare('PRAGMA foreign_key_check').all()).results,
    [],
  );
  return files.length;
}

interface Campaign {
  buyerNode: string;
  model: string;
  freeModel?: string;
  campaignDigest: string;
  signingKey: string;
  fetch(request: Request): Promise<Response>;
}

function creditService(campaign: Campaign) {
  return async (request: EdgeRequest) => {
    assert.equal(request.method, 'POST');
    const result = await campaign.fetch(
      new Request(request.url, {
        method: 'POST',
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      }),
    );
    return new EdgeResponse(await result.arrayBuffer(), {
      status: result.status,
      headers: Object.fromEntries(result.headers),
    });
  };
}

const assetTypes = new Map([
  ['.html', 'text/html'],
  ['.js', 'text/javascript'],
  ['.css', 'text/css'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
]);
async function asset(request: EdgeRequest) {
  const route = new URL(request.url).pathname;
  const file = route === '/' ? 'index.html' : route.slice(1);
  const type = assetTypes.get(extname(file));
  if (type && /^(?:chunks\/)?[\w.-]+$/.test(file)) {
    try {
      const bytes = await readFile(join(app, 'dist/site', file));
      return new EdgeResponse(bytes, { headers: { 'content-type': type } });
    } catch {}
  }
  return new EdgeResponse(null, { status: 404 });
}

interface Invitations {
  invitees: number[];
  slots?: ReturnType<typeof sharedSlot>[];
}

interface InvitedPool extends Invitations {
  buyers: unknown[];
  upstream?: (request: EdgeRequest) => EdgeResponse;
}

export async function startWorker(
  root: string,
  profile?:
    | Campaign
    | InvitedPool
    | Invitations
    | { device: Account }
    | { slots: ReturnType<typeof sharedSlot>[] },
) {
  const campaign = profile && 'signingKey' in profile ? profile : undefined;
  const device = profile && 'device' in profile ? profile.device : undefined;
  const invitees =
    profile && 'invitees' in profile ? profile.invitees : undefined;
  const slots = profile && 'slots' in profile ? profile.slots : undefined;
  const pool = profile && 'buyers' in profile ? profile : undefined;
  const github = issuer();
  const slot = campaign
    ? {
        ...sharedSlot(),
        models: campaign.freeModel ? [campaign.freeModel] : [],
        promotions: [campaign.model],
        buyerNode: campaign.buyerNode,
      }
    : sharedSlot();
  const site = await bundle(root);
  if (campaign) {
    const code = await readFile(site.scriptPath, 'utf8');
    assert.match(campaign.campaignDigest, /^[a-f0-9]{64}$/);
    assert.equal(code.split(WELCOME_OFFER_DIGEST).length, 2);
    await writeFile(
      site.scriptPath,
      code.replace(WELCOME_OFFER_DIGEST, campaign.campaignDigest),
    );
  }
  const edge = new Miniflare(
    convertV4MiniflareOptions({
      ...site,
      ...(slots && {
        unsafeDirectSockets: [{ host: '127.0.0.1', port: 0, proxy: true }],
      }),
      bindings: {
        ORIGIN: consoleOrigin,
        API_ORIGIN: new URL(api).origin,
        ACCOUNTS: JSON.stringify(
          device
            ? [device]
            : (invitees?.map((id) => ({
                id: String(id),
                login: 'fixture-' + id,
                managedOnly: true,
              })) ?? []),
        ),
        AUTH_SECRET: freshSecret(),
        BYOK_MASTER: randomBytes(32).toString('base64'),
        OPEN_SIGNUP: pool ? '0' : invitees || device ? 'invited' : '1',
        ...((device || slots) && { INFERENCE_METRICS: '1' }),
        STRIPE_ENABLED: '0',
        CREDITS_ENABLED: pool ? '1' : '0',
        ...(!device && {
          GITHUB_CLIENT_ID: 'fixture',
          GITHUB_CLIENT_SECRET: freshSecret(),
          SHARED_BUYERS: JSON.stringify(pool ? [] : (slots ?? [slot])),
        }),
        ...(pool && { MANAGED_BUYERS: JSON.stringify(pool.buyers) }),
        ...(campaign && { PROMOTION_SIGNING_KEY: campaign.signingKey }),
      },
      durableObjects: {
        HOSTS: { className: 'BuyerBridge', useSQLite: true },
      },
      d1Databases: ['DB', 'Promos', 'Listings'],
      outboundService: (request) =>
        pool?.upstream &&
        request.url === 'https://api.openai.com/v1/chat/completions'
          ? pool.upstream(request)
          : github.exchange(request),
      serviceBindings: {
        ...(campaign && { PROMOTION_CREDITS: creditService(campaign) }),
        ASSETS: asset,
      },
      ratelimits: {
        LOGIN_LIMITER: {
          namespace_id: '1',
          simple: { limit: 5, period: 60 },
        },
      },
    }),
  );
  return { edge, github, slot };
}
