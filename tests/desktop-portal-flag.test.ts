import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { build, type Plugin } from 'esbuild';

import { DESKTOP_FEATURE } from '@gyblos/desktop/feature-flags';
import { APP_MODE, resolveAppMode } from '@gyblos/desktop/portal-mode';

const repository = process.cwd();
const modulePaths = [
  join(repository, 'node_modules'),
  join(repository, 'apps/desktop/node_modules'),
];

type RendererHarness = {
  renderModeSwitch(enabled: boolean): string;
  renderTools(enabled: boolean, mode: string): string;
  toolsSurfaceType(enabled: boolean, mode: string): string;
};

async function rendererHarness(directory: string): Promise<RendererHarness> {
  const entry = join(directory, 'portal-renderer-harness.tsx');
  const output = join(directory, 'portal-renderer-harness.cjs');
  await writeFile(
    entry,
    `import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PortalModeSwitch } from '@gyblos/desktop/portal-mode-switch';
import { ToolsWorkspace } from '@gyblos/desktop/tools-workspace';

export function renderModeSwitch(enabled) {
  return renderToStaticMarkup(
    createElement(PortalModeSwitch, {
      enabled,
      value: 'solo',
      onChange() {},
    }),
  );
}
export function renderTools(enabled, mode) {
  return renderToStaticMarkup(
    createElement(ToolsWorkspace, {
      enabled,
      mode,
      section: 'sharing',
      onSection() {},
    }),
  );
}
export function toolsSurfaceType(enabled, mode) {
  const rendered = ToolsWorkspace({
    enabled,
    mode,
    section: 'sharing',
    onSection() {},
  });
  return rendered && typeof rendered === 'object' && 'type' in rendered
    ? String(rendered.type.name || rendered.type)
    : 'empty';
}
`,
  );
  await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: output,
    jsx: 'automatic',
    nodePaths: modulePaths,
    logLevel: 'silent',
  });
  return (await import(pathToFileURL(output).href)) as RendererHarness;
}

function preloadElectronDouble(capture: string): Plugin {
  return {
    name: 'desktop-preload-electron-double',
    setup(bundle) {
      bundle.onResolve({ filter: /^electron$/ }, () => ({
        path: 'electron',
        namespace: 'desktop-preload-electron-double',
      }));
      bundle.onLoad(
        { filter: /.*/, namespace: 'desktop-preload-electron-double' },
        () => ({
          contents: `import { appendFileSync } from 'node:fs';
export const contextBridge = {
  exposeInMainWorld(name, value) {
    const exposed = String(name);
    appendFileSync(${JSON.stringify(capture)}, exposed + '\\n');
    if (exposed === 'desktopWindow' && Object.hasOwn(value, 'portal'))
      appendFileSync(${JSON.stringify(capture)}, 'desktopWindow.portal\\n');
  },
};
export const ipcRenderer = {
  invoke: async () => undefined,
  on() {},
  removeListener() {},
};
`,
        }),
      );
    },
  };
}

async function preloadExposures(
  directory: string,
  label: string,
  enabled: boolean,
): Promise<Set<string>> {
  const capture = join(directory, label + '-exposures.txt');
  const output = join(directory, label + '-preload.cjs');
  await writeFile(capture, '');
  await build({
    entryPoints: [join(repository, 'apps/desktop/src/preload.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: output,
    plugins: [preloadElectronDouble(capture)],
    nodePaths: modulePaths,
    logLevel: 'silent',
  });
  const key = DESKTOP_FEATURE.PORTAL;
  const previous = process.env[key];
  if (enabled) process.env[key] = '1';
  else delete process.env[key];
  try {
    await import(pathToFileURL(output).href);
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  return new Set(
    (await readFile(capture, 'utf8')).split('\n').filter((line) => line),
  );
}

void test('the portal flag removes the mode switch and restores it with both choices', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gyb-portal-renderer-flag-'));
  try {
    const harness = await rendererHarness(directory);
    assert.equal(harness.renderModeSwitch(false), '');
    const enabled = harness.renderModeSwitch(true);
    assert.match(enabled, /role="radiogroup"/);
    assert.match(enabled, /data-value="solo"/);
    assert.match(enabled, /data-value="portal"/);
    assert.match(enabled, />Solo</);
    assert.match(enabled, />Portal</);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test('the tools workspace renders the pre-portal solo surface unless portal is enabled', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gyb-portal-tools-flag-'));
  try {
    const harness = await rendererHarness(directory);
    assert.equal(resolveAppMode(false, APP_MODE.PORTAL), APP_MODE.SOLO);
    assert.equal(resolveAppMode(true, APP_MODE.PORTAL), APP_MODE.PORTAL);
    assert.equal(
      harness.toolsSurfaceType(false, APP_MODE.PORTAL),
      'Applications',
    );
    const solo = harness.renderTools(false, APP_MODE.PORTAL);
    assert.match(solo, /Web services/);
    assert.doesNotMatch(solo, /portal-page/);
    assert.equal(harness.toolsSurfaceType(true, APP_MODE.PORTAL), 'Portal');
    assert.equal(harness.toolsSurfaceType(true, APP_MODE.SOLO), 'Applications');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test('the preload exposes the portal remote bridge only when the feature is enabled', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gyb-portal-preload-flag-'));
  try {
    const disabled = await preloadExposures(directory, 'disabled', false);
    assert.equal(disabled.has('desktopWindow'), true);
    assert.equal(disabled.has('desktopWindow.portal'), false);
    assert.equal(disabled.has('desktopRemoteAccess'), false);
    const enabled = await preloadExposures(directory, 'enabled', true);
    assert.equal(enabled.has('desktopWindow.portal'), true);
    assert.equal(enabled.has('desktopRemoteAccess'), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test('host registration activates only through the same portal feature flag', async () => {
  const { desktopPortalEnabled, desktopPortalRegistration } =
    await import('@gyblos/desktop/feature-flags');
  assert.equal(desktopPortalEnabled({}), false);
  assert.equal(desktopPortalEnabled({ [DESKTOP_FEATURE.PORTAL]: '1' }), true);
  let registrations = 0;
  const register = () => {
    registrations++;
    return { registered: true };
  };
  assert.equal(
    desktopPortalRegistration(desktopPortalEnabled({}), register),
    null,
  );
  assert.equal(registrations, 0);
  assert.deepEqual(
    desktopPortalRegistration(
      desktopPortalEnabled({ [DESKTOP_FEATURE.PORTAL]: '1' }),
      register,
    ),
    { registered: true },
  );
  assert.equal(registrations, 1);
});
