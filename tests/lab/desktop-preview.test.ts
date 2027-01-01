// Validates synthetic browser fixtures against the unchanged desktop's public parsers; no network or keys.
import assert from 'node:assert/strict';
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { parseChatArchiveLoad } from '@gyblos/desktop/chat-archive-model';
import { ONBOARDING_MARKER } from '@gyblos/desktop/onboarding-state';
import {
  parseUsdcApiState,
  USDC_API_ACTION,
} from '@gyblos/desktop/usdc-api-model';
import { parseWalletSummary, WALLET_STATUS } from '@gyblos/desktop/wallet';
import { parseWalletCollection } from '@gyblos/desktop/wallet-settings-model';
import { parseX402Result, X402_ACTION } from '@gyblos/desktop/x402-model';
import { CATALOG_STATE, parseNetworkCatalog } from '@gyblos/node/catalog-model';

import { render } from '../../lab/tools/desktop-preview/preview-render';
import { object, previewFixture } from '../support/desktop-preview-fixture';
import { assertImportsInert } from '../support/inertness';

let output = '';
let bridge = '';
let temporary = '';
before(async () => {
  let build: typeof import('../../lab/tools/desktop-preview/build') | undefined;
  await assertImportsInert(async () => {
    build = await import('../../lab/tools/desktop-preview/build');
    await import('../../lab/tools/desktop-preview/browser');
  });
  assert.ok(build);
  temporary = await mkdtemp(resolve(tmpdir(), 'gyblos-web-preview-test-'));
  output = await build.buildPreview(resolve(temporary, 'output'));
  bridge = resolve(output, 'preview.js');
});
after(async () => {
  if (temporary) await rm(temporary, { recursive: true, force: true });
});
const fixture = (search?: string) => previewFixture(bridge, search);
void test('preview opens past the wallet gate unless an onboarding state is requested', async () => {
  const opened = await fixture();
  assert.equal(
    await opened('desktopOnboarding', 'marker'),
    ONBOARDING_MARKER.VERIFIED,
  );
  const gated = await fixture('?onboarding=new');
  assert.equal(await gated('desktopOnboarding', 'marker'), null);
  assert.equal(
    parseWalletSummary(await gated('desktopWallet', 'summary')).status,
    WALLET_STATUS.LOCKED,
  );
});
void test('preview restores example conversation history with a completed response', async () => {
  const call = await fixture();
  const result = parseChatArchiveLoad(
    await call('desktopConversations', 'load'),
  );
  assert.equal(result.available, true);
  assert.equal(result.archive?.sessions.length, 4);
  assert.equal(result.archive?.sessions.at(-1)?.messages.length, 2);
  assert.equal(
    result.archive?.sessions.at(-1)?.messages.at(-1)?.model.name,
    'qwen3-0.6b',
  );
});
void test('preview exposes bounded synthetic API key metadata without a credential', async () => {
  const call = await fixture();
  const result = parseUsdcApiState(
    await call('desktopUsdcApiKeys', 'run', { action: 'status' }),
  );
  assert.equal(result.snapshot?.keys[0]?.limitAtomic, '10000');
  assert.equal(result.snapshot?.keys[0]?.spentAtomic, '2000');
  assert.doesNotMatch(
    JSON.stringify(result),
    /PREVIEW_ONLY_NOT_A_VALID_API_KEY/,
  );
});
void test('the optional chat budget excludes API keys and preserves individual limits', async () => {
  const call = await fixture('?screen=payments&review=ten-chats');
  const readAccount = async () =>
    object(await call('previewAccountBudget', 'current'));
  const original = await readAccount();
  assert.equal(original.limitAtomic, '1000000');
  assert.equal(original.spentAtomic, '0');
  const setLimit = async (limitAtomic: string) =>
    parseX402Result(
      await call('desktopX402', 'run', {
        action: X402_ACTION.AUTHORIZE,
        limitAtomic,
      }),
    );
  assert.ok((await setLimit('-1')).error);
  assert.deepEqual(await readAccount(), original);
  assert.equal((await setLimit('6000')).error, undefined);
  assert.equal((await readAccount()).limitAtomic, '6000');
  const keys = parseUsdcApiState(
    await call('desktopUsdcApiKeys', 'run', { action: 'status' }),
  );
  assert.equal(keys.snapshot?.keys[0]?.limitAtomic, '10000');
});
void test('preview buyer status is runtime-loadable and keeps free replies transaction-free', async () => {
  const call = await fixture();
  const result = parseX402Result(
    await call('desktopX402', 'run', { action: 'status' }),
  );
  assert.equal(result.summary.active, true);
  assert.equal(result.summary.records[0]?.transaction, null);
  assert.equal(result.summary.records[0]?.chargeAtomic, '0');
});
void test('example replies carry the age that the sidebar groups each chat by', async () => {
  const { previewChatAgeDays } =
    await import('../../lab/tools/desktop-preview/chat-seed');
  for (const search of ['', '?review=ten-chats']) {
    const call = await fixture(search);
    const { records } = parseX402Result(
      await call('desktopX402', 'run', { action: 'status' }),
    ).summary;
    for (const [index, { at }] of records.entries())
      assert.equal(
        Math.floor((Date.now() - at) / 86_400_000),
        index === records.length - 1 ? 0 : previewChatAgeDays(index),
      );
  }
});
void test('preview network catalog passes the desktop contract with models offered by several sellers', async () => {
  const call = await fixture();
  const catalog = parseNetworkCatalog(await call('desktopCatalog', 'summary'));
  assert.equal(catalog.state, CATALOG_STATE.READY);
  const prices = (models: typeof catalog.models) =>
    models.map((model) => model.modelId + ' ' + model.inputAtomicPerMtok);
  assert.deepEqual(prices(catalog.models), [
    'qwen3-0.6b 0',
    'qwen3-0.6b 52000',
    'qwen3-0.6b 80000',
    'llama-3.2-3b 60000',
    'llama-3.2-3b 90000',
    'gemma-3-4b 70000',
  ]);
  const lookup = async (query: string) =>
    parseNetworkCatalog(await call('desktopCatalog', 'lookup', query)).models;
  assert.deepEqual(prices(await lookup('llama-3.2-3b')), [
    'llama-3.2-3b 60000',
    'llama-3.2-3b 90000',
  ]);
});

void test('preview wallet collection contains public example metadata only', async () => {
  const call = await fixture();
  const result = parseWalletCollection(
    await call('desktopWallet', 'collection'),
  );
  assert.equal(result.wallet.status, 'ready');
  assert.equal(result.wallet.fundingEnabled, false);
});
void test('wallet backup review reflects verified and needed states in the collection', async () => {
  for (const [state, verified] of [
    ['verified', true],
    ['needed', false],
  ] as const) {
    const call = await fixture(
      '?screen=payments&review=wallet-backup&backup=' + state,
    );
    const { wallet, wallets } = parseWalletCollection(
      await call('desktopWallet', 'collection'),
    );
    assert.equal(wallet.backupVerified, verified);
    assert.equal(wallets[0]?.backupVerified, verified);
  }
});
void test('preview connect reports each tool settings file and key file', async () => {
  const call = await fixture();
  const connect = async (tool: string) =>
    parseUsdcApiState(
      await call('desktopUsdcApiKeys', 'run', {
        action: USDC_API_ACTION.WRITE_AGENT,
        tool,
        id: '00000000-0000-4000-8000-000000000002',
      }),
    ).setup;
  const codex = await connect('codex');
  const claude = await connect('claude');
  const profile = '~/Library/Application Support/gyblos-desktop';
  assert.equal(codex?.path, '~/.codex/config.toml');
  assert.equal(
    codex?.keyFile,
    `${profile}/agent-keys/codex-00000000-0000-4000-8000-000000000002.key`,
  );
  assert.equal(codex?.command, undefined);
  assert.equal(claude?.path, `${profile}/claude-code.json`);
  assert.equal(
    claude?.command,
    `claude --settings "${profile}/claude-code.json"`,
  );
});
void test('preview build retains a desktop baseline and declares its brand proposal', async () => {
  const text = await readFile(resolve(output, 'source-manifest.json'), 'utf8');
  const data: unknown = JSON.parse(text);
  const manifest = object(data);
  assert.equal(manifest.nativeServices, false);
  assert.equal(manifest.syntheticData, true);
  const brand = object(manifest.brand);
  const tokens = object(brand.themeTokens);
  assert.equal(tokens.blue, '#0a28f0');
  assert.equal(tokens.charcoal, '#141414');
  assert.equal(brand.kitVersion, '4.0.0');
  const baseline = object(manifest.baselineAssets);
  const preview = object(manifest.previewAssets);
  for (const [directory, assets] of [
    [resolve(output, 'desktop'), baseline],
    [output, preview],
  ] as const) {
    const files = (await readdir(resolve(directory, 'assets'))).filter((name) =>
      /\.(?:css|js)$/.test(name),
    );
    assert.ok(files.some((name) => name.startsWith('desktop-app-')));
    assert.deepEqual(Object.keys(assets).sort(), files.sort());
  }
  assert.notDeepEqual(baseline, preview);
});
void test('preview blocks network access and uses only its synthetic bridge', async () => {
  const html = await readFile(resolve(output, 'index.html'), 'utf8');
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /src="\.\/preview.js"/);
  const withoutViteHints = html
    .replaceAll('rel="modulepreload"', '')
    .replaceAll(/href="\.\/assets\/preload-helper-[\w-]+\.js"/g, '');
  assert.doesNotMatch(
    withoutViteHints,
    /review-flow|preview-bridge|preload|worker/,
  );
});
void test('preview modules are inert until explicitly started', async () => {
  await assertImportsInert(async () => {
    await import('../../lab/tools/desktop-preview/host');
    await import('../../lab/tools/desktop-preview/browser');
    await import('../../lab/tools/desktop-preview/build');
  });
});

void test('preview Settings URL selects the documented initial route', async () => {
  const call = await fixture('?screen=settings');
  assert.equal(call.observations.length, 1);
});
void test('preview closing Chat spending permission retains the observed payment history', async () => {
  const call = await fixture();
  const before = parseX402Result(
    await call('desktopX402', 'run', { action: X402_ACTION.STATUS }),
  );
  const after = parseX402Result(
    await call('desktopX402', 'run', { action: X402_ACTION.FINISH }),
  );
  assert.equal(after.summary.active, false);
  assert.deepEqual(after.summary.records, before.summary.records);
  assert.equal(after.summary.sessionId, before.summary.sessionId);
  assert.equal(after.summary.limitAtomic, before.summary.limitAtomic);
});

void test('preview Vite configuration ignores synthetic local environment and configuration files', async () => {
  const { isolatePreviewBuild } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const { resolveConfig } = await import('vite');
  await writeFile(
    resolve(temporary, '.env.production'),
    'VITE_PREVIEW_REVIEW_CANARY=DO_NOT_BUNDLE\n',
  );
  await writeFile(
    resolve(temporary, 'vite.config.mjs'),
    "throw new Error('PREVIEW_CONFIG_MUST_NOT_RUN');\n",
  );
  const config = await resolveConfig(
    isolatePreviewBuild({ root: temporary }),
    'build',
  );
  assert.equal(config.env.VITE_PREVIEW_REVIEW_CANARY, undefined);
  assert.equal(config.configFile, undefined);
  assert.equal(config.envDir, false);
  assert.deepEqual(config.envPrefix, []);
});
void test('preview brand hooks normalize Windows module identifiers', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const key = await readFile(
    new URL('../../apps/desktop/src/ui/PrivateKey.tsx', import.meta.url),
    'utf8',
  );
  const signal = await readFile(
    new URL('../../apps/desktop/src/ui/Signal.tsx', import.meta.url),
    'utf8',
  );
  const desktop = 'C:\\repo\\apps\\desktop';
  assert.match(
    transformBrand(
      key,
      'C:/repo/apps/desktop/src/ui/PrivateKey.tsx',
      desktop,
    ) ?? '',
    /URLSearchParams\(location[.]search\)[.]has/,
  );
  assert.equal(
    transformBrand(signal, 'C:/repo/apps/desktop/src/ui/Signal.tsx', desktop),
    undefined,
  );
  assert.match(signal, /startup-mark-dark[.]svg/);
});
void test('preview brand hooks accept Windows CRLF source files', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const key = await readFile(
    new URL('../../apps/desktop/src/ui/PrivateKey.tsx', import.meta.url),
    'utf8',
  );
  assert.match(
    transformBrand(
      key.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'),
      'C:/repo/apps/desktop/src/ui/PrivateKey.tsx',
      'C:/repo/apps/desktop',
    ) ?? '',
    /URLSearchParams\(location[.]search\)[.]has/,
  );
});

void test('ten example chats share one spending limit and have individually attributable receipts', async () => {
  const call = await fixture('?screen=payments&review=ten-chats');
  const { archive } = parseChatArchiveLoad(
    await call('desktopConversations', 'load'),
  );
  const { summary } = parseX402Result(
    await call('desktopX402', 'run', { action: X402_ACTION.STATUS }),
  );
  const chats = archive?.sessions.filter((chat) => chat.messages.length) ?? [];
  assert.equal(chats.length, 10);
  assert.equal(summary.records.length, 10);
  for (const chat of chats) {
    assert.ok(
      summary.records.some(
        (record) =>
          record.sessionId === summary.sessionId &&
          chat.messages.some(
            (message) => message.id === record.id + '-assistant',
          ),
      ),
    );
  }
});

void test('reviewing an uncertain turn leaves its reservation and response count unchanged', async () => {
  const call = await fixture('?screen=chat&review=failed-turn');
  const state = async (action: string) =>
    parseX402Result(await call('desktopX402', 'run', { action }));
  const initial = await state(X402_ACTION.STATUS);
  assert.equal(initial.summary.blocked, true);
  const reviewed = await state(X402_ACTION.REVIEW);
  assert.deepEqual(reviewed.summary, initial.summary);
  const send = await call('desktopX402', 'run', {
    action: X402_ACTION.SEND,
    id: 'blocked-question',
    prompt: 'Synthetic duplicate',
  });
  assert.equal(parseX402Result(send).reply, undefined);
  assert.deepEqual((await state(X402_ACTION.STATUS)).summary, initial.summary);
});

void test('starting an unconfigured preview makes a free chat session available', async () => {
  const call = await fixture('?connection-state=unconfigured&keys=empty');
  const status = async () =>
    parseX402Result(
      await call('desktopX402', 'run', { action: X402_ACTION.STATUS }),
    );
  assert.equal((await status()).summary.active, false);
  await call('desktopX402', 'run', { action: X402_ACTION.START_BUYER });
  const started = await status();
  assert.equal(started.summary.active, true);
  assert.equal(started.policy?.maxAtomic, '0');
  assert.equal(started.summary.policy?.policyId, started.policy?.policyId);
});

async function startupPage(broken: boolean) {
  const folder = await mkdtemp(resolve(temporary, 'startup-'));
  await cp(resolve(output, 'desktop'), folder, { recursive: true });
  const index = resolve(folder, 'index.html');
  const html = await readFile(index, 'utf8');
  await cp(bridge, resolve(folder, 'preview.js'));
  await writeFile(
    index,
    html.replace(
      '</body>',
      '<script src="./preview.js"></script><script src="./probe.js"></script></body>',
    ),
  );
  await writeFile(
    resolve(folder, 'probe.js'),
    `
    const root = document.getElementById('root');
    const page = document.documentElement.dataset;
    const watch = new MutationObserver(() => {
      if (!root.childElementCount) page.blank = 'yes';
      if (root.querySelector('#app-workspace') || root.textContent.includes('Retry') || page.failed) {
        page.probePassed = 'done';
        watch.disconnect();
      }
    });
    watch.observe(root, {childList:true, subtree:true});
    window.addEventListener('error', () => { page.failed = 'yes'; root.append(document.createElement('aside')); });
  `,
  );
  if (broken) {
    const assets = resolve(folder, 'assets');
    const chunk = (await readdir(assets)).find((name) =>
      /^desktop-app-.*\.js$/.test(name),
    );
    assert.ok(chunk);
    await rm(resolve(assets, chunk));
  }
  return render(resolve(folder, 'browser'), pathToFileURL(index), 1024);
}

void test('signed-in startup keeps content visible until the workspace mounts', async () => {
  const html = await startupPage(false);
  assert.ok(html.includes('id="app-workspace"'));
  assert.ok(
    !html.includes('data-blank="yes"'),
    'the signed-in window went blank',
  );
});

void test('signed-in startup offers recovery when the workspace is unavailable', async () => {
  const html = await startupPage(true);
  assert.ok(html.includes('Retry'));
  assert.ok(!html.includes('data-blank="yes"'));
});
