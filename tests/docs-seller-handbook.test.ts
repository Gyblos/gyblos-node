// Verifies the public seller handbook as a connected journey and executes its complete TOML examples.
// Offline: only source files and pure public configuration entries; never reads operator state.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import test from 'node:test';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { chargeV2 } from '@gyblos/core/pricing-v2';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { listedPrices } from '@gyblos/node/seller-offer';
import { sellerSettings } from '@gyblos/node/seller-settings';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';

import { BASE, FREE_SELLER_OFFER, offer } from './support/node-config-fixtures';

const CONTENT = join(import.meta.dirname, '../apps/docs/content/docs');
const JOURNEY = [
  'index',
  'getting-started/how-it-works',
  'getting-started/beta',
  'getting-started/sol-and-fees',
  'getting-started/glossary',
  'sellers/beta-guide',
  'sellers/vllm',
  'sellers/transports',
  'sellers/manual-install',
  'sellers/register-publish',
  'sellers/models-offers',
  'sellers/requests-at-once',
  'sellers/get-paid',
  'sellers/operate',
  'sellers/identity',
  'sellers/model-verification',
  'buyers/desktop-app',
  'buyers/use-from-code',
  'buyers/opencode',
  'buyers/claude-code',
  'buyers/codex',
  'buyers/pi',
  'buyers/openclaw',
  'buyers/hermes',
  'buyers/gateway',
  'buyers/command-line',
  'buyers/payment-channel-settings',
  'reference/cli',
  'reference/configuration',
  'reference/data-and-privacy',
  'reference/explorer',
  'reference/local-buyer-api',
  'help/troubleshooting',
];

async function authored(directory = CONTENT): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory()
        ? authored(path)
        : path.endsWith('.mdx')
          ? [path]
          : [];
    }),
  );
  return nested.flat();
}

const page = (slug: string, locale: string) =>
  readFile(join(CONTENT, `${slug}${locale === 'es' ? '.es' : ''}.mdx`), 'utf8');

void test('docs handbook: both sidebars expose the complete seller journey without orphan pages', async () => {
  for (const locale of ['en', 'es']) {
    const reached: string[] = [];
    async function visit(directory: string) {
      const path = join(
        CONTENT,
        directory,
        `meta${locale === 'es' ? '.es' : ''}.json`,
      );
      const value: unknown = JSON.parse(await readFile(path, 'utf8'));
      assert.ok(value && typeof value === 'object' && 'pages' in value);
      assert.ok(Array.isArray(value.pages));
      for (const entry of value.pages) {
        assert.equal(typeof entry, 'string');
        // Fumadocs supports named internal links and reparenting with ../ paths.
        const link = /^\[[^\]]+\]\((\/[^)]+)\)$/.exec(entry);
        if (link) assert.ok(link[1]?.startsWith(`/${locale}`), entry);
        const slug = link
          ? link[1]!.replace(new RegExp(`^/${locale}/?`), '') || 'index'
          : relative(CONTENT, join(CONTENT, directory, entry));
        if (JOURNEY.includes(slug)) {
          const text = await page(slug, locale);
          assert.match(text, /^---\ntitle: .+\ndescription: .+\n---/);
          assert.ok(text.length > 500, slug);
          reached.push(slug);
        } else await visit(slug);
      }
    }
    await visit('');
    assert.deepEqual(reached.sort(), [...JOURNEY].sort(), locale);
    const inventory = (await authored())
      .filter((path) => path.endsWith('.es.mdx') === (locale === 'es'))
      .map((path) =>
        path.slice(CONTENT.length + 1).replace(/(?:\.es)?\.mdx$/, ''),
      );
    assert.deepEqual(
      reached.sort(),
      inventory.sort(),
      `${locale}: orphan page`,
    );
  }
});

void test('docs handbook: complete configuration examples validate and resolve for the free seller', async () => {
  for (const locale of ['en', 'es']) {
    let checked = 0;
    for (const slug of JOURNEY) {
      for (const block of (await page(slug, locale)).matchAll(
        /```toml\n([\s\S]*?)```/g,
      )) {
        if (!/^version = 1$/m.test(block[1]!)) continue;
        const result = parseNodeConfig(block[1]!);
        assert.ok(result.ok, `${locale}/${slug}: ${JSON.stringify(result)}`);
        const settings = sellerSettings(result.config, {});
        assert.ok(settings.offers.length > 0, slug);
        assert.ok(
          settings.offers.every(
            (offer) => offer.offer.kind === OFFER_PRICING_KINDS.FREE,
          ),
          slug,
        );
        checked++;
      }
    }
    assert.ok(
      checked >= 2,
      `${locale}: expected complete configuration and edited-offer examples`,
    );
  }
});

void test('docs handbook: the cached input example charges each input token once', async () => {
  for (const locale of ['en', 'es']) {
    const text = await page('sellers/get-paid', locale);
    const pricing = text.match(/```toml\n(\[offers\.price\][^`]+)```/u)?.[1];
    assert.ok(pricing, locale);
    const config = parseNodeConfig(
      BASE + offer({ model: 'qwen3:0.6b', pricing }),
    );
    assert.ok(config.ok, locale);
    const model = sellerSettings(config.config, {}, { paidSelling: true })
      .offers[0]?.offer;
    assert.ok(model, locale);
    const prices = listedPrices(model);
    const usage = { input: 5000, output: 500 };
    const full = chargeV2(usage, prices);
    const warm = chargeV2({ ...usage, cachedInputTokens: 4000 }, prices);
    assert.equal(full, 364n);
    assert.equal(warm, 198n);
    assert.ok(
      text.includes(full.toString()) && text.includes(warm.toString()),
      locale,
    );
  }
});

void test('docs handbook: cache coverage includes reported zero and excludes unknown input', async () => {
  for (const locale of ['en', 'es']) {
    const gateway = await page('buyers/gateway', locale);
    const rows = [
      ...gateway.matchAll(/^\| [ABC] +\| +(\d+) +\| +(\d+|—) +\|$/gm),
    ];
    assert.equal(rows.length, 3, locale);
    const measured = rows.filter((row) => row[2] !== '—');
    assert.equal(measured.length, 2, locale);
    assert.ok(
      measured.some((row) => row[2] === '0'),
      locale,
    );
    const total = measured.reduce((sum, row) => sum + Number(row[1]), 0);
    const hits = measured.reduce((sum, row) => sum + Number(row[2]), 0);
    assert.ok(gateway.includes((100 * hits) / total + '%'), locale);
    assert.ok(gateway.includes('Cached input tokens'), locale);
    const cli = await page('buyers/command-line', locale);
    assert.ok(cli.includes('data.usage.cachedInputTokens'), locale);
    const api = await page('buyers/use-from-code', locale);
    for (const key of [
      'prompt_tokens_details.cached_tokens',
      'input_tokens_details.cached_tokens',
      'cache_read_input_tokens',
    ])
      assert.ok(api.includes(key), key);
    const privacy = await page('reference/data-and-privacy', locale);
    assert.match(
      privacy,
      locale === 'en'
        ? /Free and paid receipts[^.]*cachedInputTokens/
        : /Los recibos gratuitos y de pago[^.]*cachedInputTokens/,
    );
  }
});

void test('docs handbook: English and Spanish preserve identical executable examples', async () => {
  for (const slug of JOURNEY) {
    const blocks = (text: string) =>
      [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((match) => match[0]);
    assert.deepEqual(
      blocks(await page(slug, 'es')),
      blocks(await page(slug, 'en')),
      slug,
    );
  }
});

void test('docs handbook: both transport examples resolve the public origin and local listener', async () => {
  for (const locale of ['en', 'es']) {
    const seller = await page('sellers/transports', locale);
    const block = /```toml\n(\[transport\][\s\S]*?)```/.exec(seller)?.[1];
    assert.ok(block);
    const parsed = parseNodeConfig(BASE + FREE_SELLER_OFFER + block);
    assert.ok(parsed.ok, locale);
    const settings = sellerSettings(parsed.config, {});
    assert.equal(settings.transportMode, 'both');
    assert.deepEqual(settings.https, {
      origin: 'https://infer.example.com',
      host: '127.0.0.1',
      port: 8443,
    });
  }
});

void test('docs handbook: each transport guide covers TLS, shared capacity, buyer checks and route privacy', async () => {
  for (const locale of ['en', 'es']) {
    const seller = await page('sellers/transports', locale);
    const buyer = await page('buyers/command-line', locale);
    const privacy = await page('reference/data-and-privacy', locale);
    for (const mode of ['iroh', 'https', 'both'])
      assert.ok(seller.includes('`' + mode + '`'), mode);
    assert.match(seller, /TLS 1\.3/);
    assert.match(seller, /session_window/);
    assert.match(seller, /tls-cert\.pem/);
    assert.match(seller, /tls-key\.pem/);
    assert.match(seller, /max_concurrent_requests/);
    const cli = await page('reference/cli', locale);
    assert.match(cli, /--https-origin/);
    assert.match(cli, /--https-bind/);
    assert.match(cli, /--max-concurrent-requests/);
    assert.match(cli, /data\.daemon\.configuredTransportMode/);
    assert.match(cli, /data\.daemon\.degraded/);
    assert.match(buyer, /GYBLOS_BUYER_TRANSPORT=https/);
    assert.match(buyer, /GYBLOS_BUYER_RELAY_ONLY=1/);
    assert.match(buyer, /--timing/);
    assert.match(buyer, /connect-iroh/);
    assert.match(buyer, /connect-https/);
    assert.match(privacy, /https_origin/);
    assert.match(privacy, /transport=auto/);
    const text = privacy.replaceAll(',', '').replace(/\s+/g, ' ');
    const records = String(BUYER_DISCOVERY.maxStateRows);
    assert.ok(
      text.includes(records + (locale === 'en' ? ' records' : ' registros')),
    );
    assert.match(
      text,
      locale === 'en'
        ? /index sequence number and three hashes/
        : /número de secuencia del índice y tres hashes/,
    );
    assert.match(privacy, /HTTPS.*`unknown`/);
  }
});

void test('docs handbook: seller and buyer pages never ask the reader to run a repository script', async () => {
  for (const slug of JOURNEY.filter((entry) =>
    /^(?:sellers|buyers)\//.test(entry),
  )) {
    for (const locale of ['en', 'es']) {
      assert.doesNotMatch(
        await page(slug, locale),
        /(?:^|`|&&|\|\||;|\|)\s*\$?\s*pnpm\s/m,
        `${locale}/${slug}`,
      );
    }
  }
});
