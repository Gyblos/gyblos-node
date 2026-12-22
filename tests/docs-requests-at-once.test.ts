import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  CONNECTIONS_PER_CONCURRENT_REQUEST,
  DOCTOR_CODES,
  OPERATIONS_PER_CONCURRENT_REQUEST,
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
  },
  {
    suffix: '.es',
    locale: 'es',
    bounds: `de 1 a ${MOST}`,
    unset: '1 por oferta',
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
  const schema = JSON.parse(
    await read('packages/node/schemas/gyblos.schema.json'),
  ).definitions.limits.properties[KEY];
  assert.deepEqual([schema.minimum, schema.maximum], [1, MOST]);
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
    assert.ok(pool?.includes(` ${CONNECTIONS_PER_CONCURRENT_REQUEST} `));
    assert.ok(pool?.includes(` ${OPERATIONS_PER_CONCURRENT_REQUEST} `));
  }
  const contributor = await read('docs/configuration.md');
  assert.match(contributor, new RegExp(`\`${KEY}\` +\\| [^|]+\\| ${MOST} `));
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
