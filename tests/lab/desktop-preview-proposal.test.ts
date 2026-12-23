import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { USDC_API_ACTION } from '@gyblos/desktop/usdc-api-model';
import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import {
  PREVIEW,
  PREVIEW_FOOTER,
  PREVIEW_INSTALL,
  PREVIEW_PROMPT,
} from '../../lab/tools/desktop-preview/constants';
import { probePreview } from '../../lab/tools/desktop-preview/probe-preview';

const preview = new URL('../../lab/tools/desktop-preview/', import.meta.url);
const read = (name: string) => readFile(new URL(name, preview), 'utf8');

const CLEANUP_RETRIES = 10;
const CLEANUP_RETRY_MS = 100;

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-proposal-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root)
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: CLEANUP_RETRIES,
      retryDelay: CLEANUP_RETRY_MS,
    });
});

void test('the proposal parameters and timings are named constants', () => {
  assert.deepEqual(PREVIEW_FOOTER, {
    QUERY: 'footer',
    AVAILABLE: 'available',
    DOWNLOADING: 'downloading',
    READY: 'ready',
    FAILED: 'failed',
  });
  assert.deepEqual(PREVIEW_PROMPT, {
    QUERY: 'prompt',
    APPLICATIONS: 'applications',
  });
  assert.equal(PREVIEW.copyFeedbackMs, 2000);
  assert.equal(PREVIEW.updateDownloadMs, 2400);
});

void test('copy actions share one component with hover, focus and a visible Copied confirmation', async () => {
  const kit = await read('views/PreviewKit.tsx.preview');
  assert.match(kit, /export function PreviewCopyButton\(/);
  assert.match(kit, /PREVIEW\.copyFeedbackMs/);
  assert.match(kit, /className="pk-copy-feedback" role="status"/);
  assert.match(kit, /<Tag tone=\{TONE\.SUCCESS\} done>Copied<\/Tag>/);
  const css = await read('preview.css');
  assert.match(css, /\.pk-copy:hover \{/);
  assert.match(
    css,
    /\.pk-copy:focus-visible \{[^}]*outline: 2px solid var\(--focus\)/,
  );
  assert.match(css, /\.pk-copy-feedback \{/);
  const build = await read('brand-build.ts');
  for (const file of [
    'src/ui/Form.tsx',
    'src/ui/BuyerFunding.tsx',
    'src/ui/WalletOnboardingSteps.tsx',
  ])
    assert.match(build, new RegExp(file.replace(/[./]/g, '\\$&')));
  assert.match(build, /'CopyButton'/);
  assert.match(kit, /export function PreviewShortWalletTurn\(/);
  assert.doesNotMatch(kit, /setTimeout\(\(\) => setCopied\(false\), 1000\)/);
});

void test("Billing's Overview has one labelled wallet address row with copy", async () => {
  const payments = await read('views/Payments.tsx.preview');
  assert.match(payments, /label="Wallet address"/);
  assert.match(payments, /PreviewCopyButton/);
  assert.doesNotMatch(payments, /<code title=\{address\}>/);
});

void test('the footer update control is only the Update to <version> button (option c)', async () => {
  const kit = await read('views/PreviewKit.tsx.preview');
  assert.match(kit, /export function PreviewUpdateControl\(/);
  assert.ok(kit.includes('Update to '));
  for (const label of [
    'Check for updates',
    'Checking for updates',
    'Up to date',
  ])
    assert.ok(!kit.includes(label), label);
  assert.match(kit, /PREVIEW_FOOTER\.QUERY/);
  assert.match(kit, /<PreviewUpdateControl/);
  const css = await read('preview.css');
  assert.doesNotMatch(
    css,
    /preview-update-refresh|preview-update-current|preview-spin/,
  );
});

void test('the Applications prompt copy lives in one module and the view renders it', async () => {
  const kit = await read('views/PreviewKit.tsx.preview');
  const copy = await read('install-location.ts');
  assert.match(kit, /export function PreviewApplicationsPrompt\(/);
  assert.match(kit, /applicationsPromptCopy\(/);
  for (const text of [
    'Move Gyblos to Applications?',
    'Gyblos is running from outside Applications. Moving it to Applications keeps it in the standard place.',
    'Move to Applications',
    'Gyblos is already in Applications',
    'Gyblos is already open from Applications',
    'Open Applications copy',
  ])
    assert.ok(copy.includes(text), text);
  assert.ok(kit.includes('Not now'));
  const status = kit.slice(kit.indexOf('export function PreviewStatusBar('));
  assert.match(status, /<PreviewApplicationsPrompt/);
});

void test('the design catalog and README document the proposal components and parameters', async () => {
  const design = await read('DESIGN.md');
  for (const name of [
    'PreviewCopyButton',
    'PreviewUpdateControl',
    'PreviewApplicationsPrompt',
  ])
    assert.match(design, new RegExp('\\| [^\\n]*`' + name + '`'), name);
  const readme = await read('README.md');
  assert.match(readme, /`footer=available\|downloading\|ready\|failed`/);
  assert.match(readme, /`prompt=applications`/);
  assert.match(readme, /`running-older`/);
  assert.doesNotMatch(readme, /icon\.html/);
});

void test('copy confirmation is visible on the wallet address row and clears after two seconds', async () => {
  const result = await probe({ screen: 'payments' }, 'checkCopyFeedback()');
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('the footer shows Update to <version> only when a newer version exists, with no idle check icon', async () => {
  const available = await probe(
    { screen: 'settings', [PREVIEW_FOOTER.QUERY]: PREVIEW_FOOTER.AVAILABLE },
    'checkFooterPinned("available")',
  );
  assert.equal(available.error, undefined);
  assert.equal(available.passed, 'yes');
  const idle = await probe({ screen: 'settings' }, 'checkFooterIdle()');
  assert.equal(idle.error, undefined);
  assert.equal(idle.passed, 'yes');
});

void test('the update dialog shows progress, then only Restart app, and a footer press starts the download', async () => {
  const kit = await read('views/PreviewKit.tsx.preview');
  assert.match(kit, /export function PreviewProgress\(/);
  for (const label of [
    'Downloading',
    'Update ready',
    'Restart app',
    'Update failed',
    'Could not update',
    'Nothing was changed.',
    'Try again',
  ])
    assert.ok(kit.includes(label), label);
  assert.doesNotMatch(kit, /Download and install/);
  assert.doesNotMatch(kit, /Restart to update/);
  assert.match(kit, /PREVIEW\.updateDownloadMs/);
  assert.doesNotMatch(kit, /DESKTOP_UPDATE\.OPEN/);
  assert.doesNotMatch(kit, /Open download page/);
  assert.doesNotMatch(kit, /shell\.openExternal|openExternal/);
});

void test('a footer press opens the progress dialog, then the dialog offers only Restart app', async () => {
  const result = await probe(
    { screen: 'settings', update: 'available' },
    'checkFooterDownloadFlow()',
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('the pinned update states show progress, Update ready and a failure that changed nothing', async () => {
  for (const footer of [
    PREVIEW_FOOTER.DOWNLOADING,
    PREVIEW_FOOTER.READY,
    PREVIEW_FOOTER.FAILED,
  ]) {
    const result = await probe(
      { screen: 'settings', [PREVIEW_FOOTER.QUERY]: footer },
      'checkFooterFlow(' + JSON.stringify(footer) + ')',
    );
    assert.equal(result.error, undefined, footer);
    assert.equal(result.passed, 'yes', footer);
  }
});

void test('the Applications prompt opens from its parameter and Not now closes it', async () => {
  const result = await probe(
    { screen: 'chat', [PREVIEW_PROMPT.QUERY]: PREVIEW_PROMPT.APPLICATIONS },
    'checkApplicationsPrompt()',
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('the Applications prompt stays hidden without its parameter', async () => {
  const result = await probe(
    { screen: 'chat' },
    'checkApplicationsPromptAbsent()',
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('a launch from the disk image opens the Applications copy when a current copy is installed', async () => {
  const result = await probe(
    {
      screen: 'chat',
      [PREVIEW_PROMPT.QUERY]: PREVIEW_PROMPT.APPLICATIONS,
      [PREVIEW_INSTALL.SOURCE_QUERY]: PREVIEW_INSTALL.SOURCE.DISK_IMAGE,
      [PREVIEW_INSTALL.INSTALLED_QUERY]: PREVIEW_INSTALL.INSTALLED.CURRENT,
    },
    "checkInstallPrompt('Gyblos is already in Applications', 'Open Applications copy')",
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('a translocated launch moves over an older Applications copy', async () => {
  const result = await probe(
    {
      screen: 'chat',
      [PREVIEW_PROMPT.QUERY]: PREVIEW_PROMPT.APPLICATIONS,
      [PREVIEW_INSTALL.SOURCE_QUERY]: PREVIEW_INSTALL.SOURCE.TRANSLOCATED,
      [PREVIEW_INSTALL.INSTALLED_QUERY]: PREVIEW_INSTALL.INSTALLED.OLDER,
    },
    "checkInstallPrompt('Move Gyblos to Applications?', 'Move to Applications')",
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('a running Applications copy is opened rather than replaced', async () => {
  const result = await probe(
    {
      screen: 'chat',
      [PREVIEW_PROMPT.QUERY]: PREVIEW_PROMPT.APPLICATIONS,
      [PREVIEW_INSTALL.SOURCE_QUERY]: PREVIEW_INSTALL.SOURCE.DISK_IMAGE,
      [PREVIEW_INSTALL.INSTALLED_QUERY]: PREVIEW_INSTALL.INSTALLED.RUNNING,
    },
    "checkInstallPrompt('Gyblos is already open from Applications', 'Open Applications copy')",
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('an older Applications copy that is running asks the user to quit it first', async () => {
  const result = await probe(
    {
      screen: 'chat',
      [PREVIEW_PROMPT.QUERY]: PREVIEW_PROMPT.APPLICATIONS,
      [PREVIEW_INSTALL.SOURCE_QUERY]: PREVIEW_INSTALL.SOURCE.DISK_IMAGE,
      [PREVIEW_INSTALL.INSTALLED_QUERY]:
        PREVIEW_INSTALL.INSTALLED.RUNNING_OLDER,
    },
    "checkInstallPrompt('Quit the older Gyblos first', 'Got it')",
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('a copy already in Applications shows no prompt even with the prompt parameter', async () => {
  const result = await probe(
    {
      screen: 'chat',
      [PREVIEW_PROMPT.QUERY]: PREVIEW_PROMPT.APPLICATIONS,
      [PREVIEW_INSTALL.SOURCE_QUERY]: PREVIEW_INSTALL.SOURCE.APPLICATIONS,
    },
    'checkApplicationsPromptAbsent()',
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('the wallet address row lines up with the USDC wallet text column', async () => {
  const result = await probe(
    { screen: 'payments' },
    'checkWalletAddressAligned()',
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('copy confirmations show Copied only when the copy request succeeded', async () => {
  const details = await read('views/UsdcApiKeyDetails.tsx.preview');
  const keys = await read('views/UsdcApiKeys.tsx.preview');
  assert.doesNotMatch(details, /\.then\(\(\) => true, \(\) => false\)/);
  assert.match(details, /Boolean\(result && !result\.error\)/);
  assert.doesNotMatch(keys, /return !result\?\.error;/);
  assert.equal(keys.match(/Boolean\(result && !result\.error\)/g)?.length, 2);
});

void test('Copy API example writes the example to the clipboard before the preview reports it copied', async () => {
  const writes: string[] = [];
  const window: Record<string, unknown> = { setTimeout, clearTimeout };
  runInNewContext(await readFile(join(dist, 'preview.js'), 'utf8'), {
    window,
    document: {
      title: '',
      documentElement: { dataset: {} },
      querySelectorAll: () => [],
    },
    MutationObserver: class {
      observe() {
        return undefined;
      }
    },
    location: { search: '' },
    localStorage: {
      setItem: () => undefined,
      removeItem: () => undefined,
    },
    crypto: webcrypto,
    navigator: {
      clipboard: {
        writeText: async (text: string) => {
          writes.push(text);
        },
      },
    },
    structuredClone,
    performance,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    console,
  });
  const usdc = window.desktopUsdcApiKeys;
  assert.ok(usdc && typeof usdc === 'object' && 'run' in usdc);
  const run = usdc.run;
  assert.equal(typeof run, 'function');
  if (typeof run !== 'function') throw new Error('Missing preview bridge');
  await run({ action: USDC_API_ACTION.COPY_EXAMPLE, id: 'preview' });
  assert.equal(writes.length, 1);
  assert.ok(writes[0]?.startsWith('curl '));
  assert.ok(writes[0]?.includes('http://127.0.0.1:8000/v1/chat/completions'));
  assert.ok(writes[0]?.includes('$GYBLOS_API_KEY'));
});

async function probe(params: Record<string, string>, invoke: string) {
  const source = await read('check-proposal.ts');
  return probePreview({
    root,
    dist,
    source,
    invoke,
    params,
    width: DESKTOP.MIN_WIDTH,
  });
}
