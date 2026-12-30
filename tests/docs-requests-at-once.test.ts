import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import {
  DOCTOR_CODES,
  MIN_CONNECTIONS_PER_SLOT,
  POOL_CONNECTIONS_PER_SLOT,
  SELLER_LIMIT_CEILINGS,
} from '@gyblos/node/constants';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { sellerLimits } from '@gyblos/node/node-config-limits';

const ROOT = join(import.meta.dirname, '..');
const DOCS = 'apps/docs/content/docs';
const KEY = 'max_concurrent_requests';
const MOST = SELLER_LIMIT_CEILINGS.maxConcurrentRequests;
const LOCALES = [
  {
    suffix: '',
    locale: 'en',
    bounds: `from 1 to ${MOST}`,
    modelBounds: `from 1 to ${BATCH_SESSION_DEFAULTS.maxSessions}`,
    unset: '1 per offer',
    poll: (seconds: number) => `every ${seconds} seconds`,
  },
  {
    suffix: '.es',
    locale: 'es',
    bounds: `de 1 a ${MOST}`,
    modelBounds: `de 1 a ${BATCH_SESSION_DEFAULTS.maxSessions}`,
    unset: '1 por oferta',
    poll: (seconds: number) => `cada ${seconds} segundos`,
  },
] as const;
const read = (path: string) => readFile(join(ROOT, path), 'utf8');

function limits(section: string) {
  return parseNodeConfig(`version = 1\n[node]\nnetwork = "devnet"\n${section}`);
}

void test('docs: the requests-at-once guide states the key, bounds and default of the code', async () => {
  assert.equal(sellerLimits().maxConcurrentRequests, undefined);
  assert.ok(limits(`[limits]\n${KEY} = ${MOST}\n`).ok);
  assert.ok(!limits(`[limits]\n${KEY} = ${MOST + 1}\n`).ok);
  assert.ok(!limits(`[limits]\n${KEY} = 0\n`).ok);
  const { [KEY]: schema, max_connections: connections } = JSON.parse(
    await read('packages/node/schemas/gyblos.schema.json'),
  ).definitions.limits.properties;
  assert.deepEqual([schema.minimum, schema.maximum], [1, MOST]);
  assert.ok(
    connections.description.includes(
      `at least ${MIN_CONNECTIONS_PER_SLOT} per request`,
    ),
  );
  for (const { suffix, bounds, unset } of LOCALES) {
    const guide = await read(`${DOCS}/sellers/requests-at-once${suffix}.mdx`);
    const example = /```toml\n([\s\S]*?)```/.exec(guide)?.[1];
    assert.ok(example);
    assert.ok(example.includes(KEY));
    assert.ok(limits(example).ok);
    assert.ok(guide.includes(bounds), bounds);
    assert.ok(guide.includes(DOCTOR_CODES.ENGINE_LIMIT_LOWER));
    const reference = await read(
      `${DOCS}/reference/configuration${suffix}.mdx`,
    );
    const row = reference
      .split('\n')
      .find((line) => line.startsWith(`| \`${KEY}\``));
    assert.deepEqual(
      row
        ?.split('|')
        .slice(2, 4)
        .map((cell) => cell.trim()),
      [unset, String(MOST)],
    );
    const pool = reference
      .split('\n- ')
      .find((item) => item.startsWith('`max_connections`'));
    assert.ok(pool?.includes(` ${POOL_CONNECTIONS_PER_SLOT} `));
    assert.ok(pool?.includes(` ${MIN_CONNECTIONS_PER_SLOT} `));
  }
  const contributor = await read('docs/configuration.md');
  assert.match(contributor, new RegExp(`\`${KEY}\` +\\| [^|]+\\| ${MOST} `));
});

void test('docs: model overrides and the connection minimum stay bounded at the maximum seller limit', async () => {
  const { maximum } = JSON.parse(
    await read('packages/node/schemas/gyblos.schema.json'),
  ).definitions.offer.properties[KEY];
  assert.equal(maximum, BATCH_SESSION_DEFAULTS.maxSessions);
  const minimum = maximum * MIN_CONNECTIONS_PER_SLOT;
  const example = (count: number) =>
    limits(`[limits]\n${KEY} = ${MOST}\nmax_connections = ${count}\n`);
  assert.ok(example(minimum).ok);
  assert.ok(!example(minimum - 1).ok);
  for (const { suffix, modelBounds } of LOCALES) {
    const guide = await read(`${DOCS}/sellers/requests-at-once${suffix}.mdx`);
    const reference = await read(
      `${DOCS}/reference/configuration${suffix}.mdx`,
    );
    for (const text of [guide, reference]) {
      assert.ok(text.includes(modelBounds), modelBounds);
      assert.ok(text.split(/\D+/u).includes(String(minimum)), suffix);
      assert.ok(text.includes('0.1.0-beta.20'), suffix);
    }
  }
});

void test('docs: the optional payment window has its own range in both guides', async () => {
  for (const { suffix, locale } of LOCALES) {
    const range = locale === 'en' ? '2 to ' : '2 a ';
    for (const slug of [
      'sellers/requests-at-once',
      'reference/configuration',
    ]) {
      const text = await read(`${DOCS}/${slug}${suffix}.mdx`);
      assert.ok(text.includes('`session_window`'), slug);
      assert.ok(
        text.includes(range + BATCH_SESSION_DEFAULTS.maxActiveRequests),
        slug,
      );
    }
  }
});

void test('docs: the pages about a full seller state how often the buyer asks again', async () => {
  for (const { suffix, poll } of LOCALES)
    for (const page of ['sellers/requests-at-once', 'buyers/use-from-code']) {
      const text = (await read(`${DOCS}/${page}${suffix}.mdx`)).replace(
        /\s+/g,
        ' ',
      );
      assert.ok(
        text.includes(poll(BUYER_ROUTING_DEFAULTS.queuePollMs / 1000)),
        page,
      );
    }
});

void test('docs: every seller page about capacity links the requests-at-once guide', async () => {
  for (const { suffix, locale } of LOCALES)
    for (const page of [
      'sellers/vllm',
      'sellers/beta-guide',
      'sellers/models-offers',
      'sellers/operate',
      'reference/configuration',
    ])
      assert.ok(
        (await read(`${DOCS}/${page}${suffix}.mdx`)).includes(
          `(/${locale}/sellers/requests-at-once`,
        ),
        `${page}${suffix}`,
      );
});

void test('docs: the guide names the Ollama version and setting of the Docker seller', async () => {
  const compose = await read('compose.yaml');
  const version = /ollama\/ollama:([\d.]+)@/.exec(compose)?.[1];
  const setting = /OLLAMA_NUM_PARALLEL: '\d+'/.exec(compose)?.[0];
  assert.ok(version && setting);
  for (const { suffix } of LOCALES) {
    const guide = await read(`${DOCS}/sellers/requests-at-once${suffix}.mdx`);
    assert.ok(guide.includes(`Ollama ${version}`));
    assert.ok(guide.includes(setting));
  }
});

void test('docs: the config schema and the buyer guide state the default requests per minute of the code', async () => {
  const { transport } = sellerLimits();
  const {
    requestsPerWindow: free,
    paidRequestsPerWindow: paid,
    globalRequestsPerWindow: total,
  } = transport;
  const { requests_per_minute: buyer, global_requests_per_minute: all } =
    JSON.parse(await read('packages/node/schemas/gyblos.schema.json'))
      .definitions.limits.properties;
  assert.ok(
    buyer.description.includes(
      `default ${paid} for paid requests and ${free} for the rest`,
    ),
  );
  assert.ok(all.description.includes(`default ${total},`));
  for (const [suffix, rate] of [
    ['', `**${free} answers per minute**, or **${paid}** when you pay`],
    ['.es', `**${free} respuestas por minuto**, o **${paid}** cuando pagas`],
  ] as const) {
    const guide = await read(`${DOCS}/buyers/use-from-code${suffix}.mdx`);
    assert.ok(guide.replace(/\s+/g, ' ').includes(rate), suffix);
  }
});
