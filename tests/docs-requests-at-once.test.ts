import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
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
    unset: '1 per offer',
    rest: (seconds: number) => `about ${seconds} seconds`,
    poll: (seconds: number) => `every ${seconds} seconds`,
  },
  {
    suffix: '.es',
    locale: 'es',
    bounds: `de 1 a ${MOST}`,
    unset: '1 por oferta',
    rest: (seconds: number) => `unos ${seconds} segundos`,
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

void test('docs: the pages about a full seller state how long the buyer skips it and how often it asks again', async () => {
  for (const { suffix, rest, poll } of LOCALES)
    for (const page of ['sellers/requests-at-once', 'buyers/use-from-code']) {
      const text = (await read(`${DOCS}/${page}${suffix}.mdx`)).replace(
        /\s+/g,
        ' ',
      );
      if (page.startsWith('sellers/'))
        assert.ok(text.includes(rest(BUYER_SELECTION.cooldownMs / 1000)), page);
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
