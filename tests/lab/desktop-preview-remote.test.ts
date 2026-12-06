import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, test } from 'node:test';

import {
  PREVIEW,
  PREVIEW_REMOTE,
  PREVIEW_REMOTE_ACTION,
  PREVIEW_REMOTE_SETUP,
} from '../../lab/tools/desktop-preview/constants';
import { previewRemoteAccess } from '../../lab/tools/desktop-preview/remote-access';

const writes: string[] = [];
const clipboard = {
  writeText: async (text: string) => {
    writes.push(text);
  },
};
const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
beforeEach(() => {
  writes.length = 0;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard },
  });
});
afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'navigator', original);
});

void test('remote access fixtures parse every documented state and default to off', async () => {
  for (const state of Object.values(PREVIEW_REMOTE)) {
    const status = await previewRemoteAccess(state).run({
      action: PREVIEW_REMOTE_ACTION.STATUS,
    });
    assert.equal(status.state, state);
    assert.equal(
      status.url,
      state === PREVIEW_REMOTE.ONLINE ? PREVIEW.remoteUrl : null,
    );
    assert.equal(
      status.inFlight,
      state === PREVIEW_REMOTE.ONLINE ? PREVIEW.remoteInFlight : null,
    );
    assert.equal(status.ready, state === PREVIEW_REMOTE.ONLINE);
    assert.equal(status.draining, false);
  }
  for (const requested of [null, 'on', 'ONLINE']) {
    const status = await previewRemoteAccess(requested).run({});
    assert.equal(status.state, PREVIEW_REMOTE.OFF);
  }
});

void test('reading remote access status never starts sharing', async () => {
  const bridge = previewRemoteAccess(null);
  for (let index = 0; index < 3; index += 1)
    assert.equal(
      (await bridge.run({ action: PREVIEW_REMOTE_ACTION.STATUS })).state,
      PREVIEW_REMOTE.OFF,
    );
  assert.deepEqual(writes, []);
});

void test('enabling starts the tunnel, goes online after the delay and stops on disable', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 0 });
  const bridge = previewRemoteAccess(null);
  const starting = await bridge.run({ action: PREVIEW_REMOTE_ACTION.ENABLE });
  assert.equal(starting.state, PREVIEW_REMOTE.STARTING);
  assert.equal(starting.url, null);
  context.mock.timers.tick(PREVIEW.remoteStartMs);
  const online = await bridge.run({ action: PREVIEW_REMOTE_ACTION.STATUS });
  assert.equal(online.state, PREVIEW_REMOTE.ONLINE);
  assert.equal(online.url, PREVIEW.remoteUrl);
  await bridge.run({ action: PREVIEW_REMOTE_ACTION.COPY_URL });
  assert.deepEqual(writes, [PREVIEW.remoteUrl]);
  const off = await bridge.run({ action: PREVIEW_REMOTE_ACTION.DISABLE });
  assert.equal(off.state, PREVIEW_REMOTE.OFF);
  assert.equal(off.url, null);
});

void test('remote access keeps the submitted public origin across updates and restarts', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 0 });
  const bridge = previewRemoteAccess(null, PREVIEW_REMOTE_SETUP.UNSET);
  const starting = await bridge.run({
    action: PREVIEW_REMOTE_ACTION.ENABLE,
    publicUrl: 'https://portal.example.com',
    token: 'abc+/_=',
  });
  assert.equal(starting.state, PREVIEW_REMOTE.STARTING);
  context.mock.timers.tick(PREVIEW.remoteStartMs);
  const online = await bridge.run({ action: PREVIEW_REMOTE_ACTION.STATUS });
  assert.equal(online.url, 'https://portal.example.com/v1');
  await bridge.run({ action: PREVIEW_REMOTE_ACTION.COPY_URL });
  assert.deepEqual(writes, ['https://portal.example.com/v1']);
  await bridge.run({ action: PREVIEW_REMOTE_ACTION.DISABLE });
  await bridge.run({
    action: PREVIEW_REMOTE_ACTION.ENABLE,
    token: 'rotated+/_=',
  });
  context.mock.timers.tick(PREVIEW.remoteStartMs);
  assert.equal(
    (await bridge.run({ action: PREVIEW_REMOTE_ACTION.STATUS })).url,
    'https://portal.example.com/v1',
  );
  await bridge.run({ action: PREVIEW_REMOTE_ACTION.DISABLE });
  await bridge.run({
    action: PREVIEW_REMOTE_ACTION.ENABLE,
    publicUrl: 'https://rotated.example.com',
  });
  context.mock.timers.tick(PREVIEW.remoteStartMs);
  assert.equal(
    (await bridge.run({ action: PREVIEW_REMOTE_ACTION.STATUS })).url,
    'https://rotated.example.com/v1',
  );
  writes.length = 0;
  await bridge.run({ action: PREVIEW_REMOTE_ACTION.COPY_URL });
  assert.deepEqual(writes, ['https://rotated.example.com/v1']);
  await bridge.run({ action: PREVIEW_REMOTE_ACTION.DISABLE });
  await bridge.run({ action: PREVIEW_REMOTE_ACTION.ENABLE });
  context.mock.timers.tick(PREVIEW.remoteStartMs);
  assert.equal(
    (await bridge.run({ action: PREVIEW_REMOTE_ACTION.STATUS })).url,
    'https://rotated.example.com/v1',
  );
});

void test('live or unavailable remote fixtures imply saved setup', async () => {
  for (const state of [
    PREVIEW_REMOTE.STARTING,
    PREVIEW_REMOTE.ONLINE,
    PREVIEW_REMOTE.BINARY_MISSING,
  ]) {
    const status = await previewRemoteAccess(
      state,
      PREVIEW_REMOTE_SETUP.UNSET,
    ).run({
      action: PREVIEW_REMOTE_ACTION.STATUS,
    });
    assert.equal(status.configured, true);
  }
});

void test('the starting fixture holds, errors retry and a missing helper never starts', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 0 });
  const starting = previewRemoteAccess(PREVIEW_REMOTE.STARTING);
  context.mock.timers.tick(PREVIEW.remoteStartMs * 10);
  assert.equal((await starting.run({})).state, PREVIEW_REMOTE.STARTING);
  const failed = previewRemoteAccess(PREVIEW_REMOTE.ERROR);
  assert.equal(
    (await failed.run({ action: PREVIEW_REMOTE_ACTION.RETRY })).state,
    PREVIEW_REMOTE.STARTING,
  );
  const missing = previewRemoteAccess(PREVIEW_REMOTE.BINARY_MISSING);
  for (const action of Object.values(PREVIEW_REMOTE_ACTION))
    assert.equal(
      (await missing.run({ action })).state,
      PREVIEW_REMOTE.BINARY_MISSING,
    );
  await previewRemoteAccess(PREVIEW_REMOTE.OFF).run({
    action: PREVIEW_REMOTE_ACTION.COPY_URL,
  });
  assert.deepEqual(writes, []);
});

void test('the synthetic public URL is reserved documentation space', () => {
  assert.equal(new URL(PREVIEW.remoteUrl).protocol, 'https:');
  assert.match(new URL(PREVIEW.remoteUrl).hostname, /(^|\.)example\.com$/);
});

void test('the portal surface keeps disclosure copy compressed and links the guide', async () => {
  const portal = await readFile(
    'lab/tools/desktop-preview/views/Portal.tsx.preview',
    'utf8',
  );
  assert.match(portal, /window\.desktopRemoteAccess/);
  assert.match(portal, /reachable from the internet while sharing is on/);
  assert.match(
    portal,
    /Cloudflare can technically see this traffic, including API keys/,
  );
  assert.match(portal, /docs\.gyblos\.com\/en\/buyers\/portal/);
  assert.doesNotMatch(portal, /sees the prompts/);
  assert.match(portal, /counts and flags are grouped by key, never by person/);
  assert.match(portal, /the URL stays reachable, but inference needs a key/);
  assert.match(portal, /preview-portal-sharebar/);
  assert.match(portal, /preview-portal-sharebar-actions/);
  assert.match(portal, /Turn on sharing/);
  assert.match(portal, /Stop sharing/);
  assert.match(portal, /preview-destructive/);
  assert.match(portal, /PREVIEW_REMOTE_ACTION\.DISABLE/);
  assert.doesNotMatch(
    portal,
    /useEffect\([^;]*PREVIEW_REMOTE_ACTION\.(ENABLE|RETRY)/,
  );
  const keys = await readFile(
    'lab/tools/desktop-preview/views/UsdcApiKeys.tsx.preview',
    'utf8',
  );
  assert.doesNotMatch(keys, /window\.desktopRemoteAccess/);
});

void test('the shell mode switch is a shared scalable segmented control with a portal review route', async () => {
  const kit = await readFile(
    'lab/tools/desktop-preview/views/PreviewKit.tsx.preview',
    'utf8',
  );
  assert.match(kit, /export function SegmentedControl\b/);
  assert.match(kit, /export function PreviewModeSwitch\b/);
  assert.match(kit, /PREVIEW_MODE\.SOLO/);
  assert.match(kit, /PREVIEW_MODE\.PORTAL/);
  assert.match(kit, /PREVIEW_MODE\.SOLO, label: 'Solo', icon: User\b/);
  assert.match(kit, /PREVIEW_MODE\.PORTAL, label: 'Portal', icon: Globe\b/);
  const layout = await readFile(
    'lab/tools/desktop-preview/layout-build.ts',
    'utf8',
  );
  assert.match(
    layout,
    /<\/nav>(\\n|\n)\s*<PreviewModeSwitch \/>/,
    'the mode switch joins the leading cluster right after the navigation arrows',
  );
  const browser = await readFile(
    'lab/tools/desktop-preview/browser.ts',
    'utf8',
  );
  assert.match(browser, /portal: UI_VIEW\.TOOLS/);
  const sidebar = await readFile(
    'lab/tools/desktop-preview/views/BuyerSidebar.tsx.preview',
    'utf8',
  );
  assert.match(sidebar, /PORTAL_RAIL/);
  assert.match(sidebar, /usePreviewMode\(\)/);
  assert.match(sidebar, /PORTAL_SECTION\.SHARING/);
  assert.match(sidebar, /PORTAL_SECTION\.KEYS/);
  assert.match(sidebar, /PORTAL_SECTION\.USAGE/);
  const portal = await readFile(
    'lab/tools/desktop-preview/views/Portal.tsx.preview',
    'utf8',
  );
  assert.match(portal, /usePortalSection/);
  assert.match(portal, /HOLDER_KIND/);
  assert.match(portal, /person: \{ label: 'Person', icon: User \}/);
  assert.match(portal, /agents: \{ label: 'Agents', icon: Robot \}/);
  assert.match(portal, /backend: \{ label: 'Backend', icon: HardDrives \}/);
  assert.match(portal, /Create access key/);
  assert.match(portal, /Adjust limit of /);
  assert.match(portal, /Hand off /);
  assert.match(portal, /RevokeConfirmation/);
  assert.match(portal, /PREVIEW_USDC_ACTION\.UPDATE_LIMIT/);
  assert.match(portal, /prompt content never appears here/);
  assert.doesNotMatch(
    portal,
    /HOLDER_GROUPS/,
    'the keys inventory is one actionable table, not per-kind grouped tables',
  );
  const keysFixture = await readFile(
    'lab/tools/desktop-preview/example-keys.ts',
    'utf8',
  );
  assert.match(keysFixture, /PORTAL_KEY_META/);
  assert.match(keysFixture, /holderType: 'team'/);
  assert.doesNotMatch(
    keysFixture,
    /spentAtomic: '\d+',\n\s+settledAtomic: '\d+',\n\s+approvedAtomic: '\d+',\n\s+reservedAtomic: '\d+',\n\s+holderType/,
    'ledger key records keep their exact wire shape; holder metadata stays in the lookup',
  );
  assert.match(kit, /iconOnly/);
  assert.match(kit, /useTooltip\(iconOnly \? option\.label : undefined\)/);
  assert.match(kit, /className="pk-mode-switch"/);
  assert.doesNotMatch(kit, /className="pk-mode-switch"\s*\n\s*iconOnly/);
  const css = await readFile('lab/tools/desktop-preview/preview.css', 'utf8');
  assert.match(
    css,
    /\.pk-segmented-control \{[^}]*border-radius: var\(--radius-control\)/,
    'the segmented control track uses the standard control radius',
  );
  assert.match(
    css,
    /\.desktop-frame \.preview-network \{[^}]*border-radius: var\(--radius-control\)/,
    'the network switch override uses the standard control radius',
  );
  assert.match(
    css,
    /pk-segmented-control button\[aria-checked='true'\] \{[^}]*background: var\(--preview-button-hover\)[^}]*border-color: color-mix\(in srgb, var\(--ink\) 34%, transparent\)[^}]*box-shadow/,
    'the selected segment reads unmistakably as a bordered raised card',
  );
  assert.match(
    css,
    /\.desktop-frame\[data-mode='portal'\]\.sidebar-collapsed[^{]*\{\s*grid-template-columns: 0 0 minmax\(0, 1fr\)/,
    'collapsing in portal mode hides the whole rail so content takes the full width',
  );
});
