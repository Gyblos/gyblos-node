import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import ts from 'typescript';

function jsxElements(
  file: ts.SourceFile,
  matches: (node: ts.JsxElement) => boolean,
): ts.JsxElement[] {
  const found: ts.JsxElement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && matches(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function desktopFrames(file: ts.SourceFile): ts.JsxElement[] {
  return jsxElements(file, (node) =>
    node.openingElement.attributes.properties.some(
      (attribute) =>
        ts.isJsxAttribute(attribute) &&
        attribute.name.getText(file) === 'className' &&
        !!attribute.initializer &&
        /\bdesktop-frame\b/.test(attribute.initializer.getText(file)),
    ),
  );
}

function mountsPrompt(frame: ts.JsxElement, file: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (
      ts.isJsxSelfClosingElement(node) &&
      node.tagName.getText(file) === 'InstallLocationPrompt'
    )
      found = true;
    ts.forEachChild(node, visit);
  };
  visit(frame);
  return found;
}

function parse(fileName: string, source: string): ts.SourceFile {
  return ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
}

void test('the install prompt does not close while a run is pending', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/InstallLocationPrompt.tsx',
    'utf8',
  );
  assert.match(source, /if \(!pending\)/);
});

void test('the install prompt is mounted inside the desktop frame', async () => {
  const renderer = await readFile('apps/desktop/src/renderer.tsx', 'utf8');
  assert.doesNotMatch(renderer, /InstallLocationPrompt/);
  const file = parse(
    'desktop-app.tsx',
    await readFile('apps/desktop/src/desktop-app.tsx', 'utf8'),
  );
  const frames = desktopFrames(file);
  assert.equal(frames.length, 1);
  assert.ok(mountsPrompt(frames[0] as ts.JsxElement, file));
});

void test('the install prompt is also mounted in the first-run onboarding frame, as it was before the move', async () => {
  const file = parse(
    'WalletOnboarding.tsx',
    await readFile('apps/desktop/src/ui/WalletOnboarding.tsx', 'utf8'),
  );
  const frames = desktopFrames(file);
  assert.equal(frames.length, 1);
  assert.ok(mountsPrompt(frames[0] as ts.JsxElement, file));
});

void test('Not now, the close control and a finished run tell the host the prompt was dismissed', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/InstallLocationPrompt.tsx',
    'utf8',
  );
  assert.match(
    source,
    /const hide = \(\) => \{\s*setOpen\(false\);\s*void window\.desktopInstall\?\.dismiss\(\)/,
  );
  assert.match(
    source,
    /<Button disabled=\{pending\} onClick=\{hide\}>\s*Not now/,
  );
  assert.match(source, /close=\{\(\) => \{\s*if \(!pending\) hide\(\);\s*\}\}/);
  assert.match(source, /if \(done === true\) hide\(\);/);
});

void test('the install bridge exposes dismiss, and the host accepts it only from the main frame and serves the prompt from the app-run session', async () => {
  const preload = await readFile('apps/desktop/src/preload.ts', 'utf8');
  assert.match(
    preload,
    /dismiss: async \(\) => \{\s*await ipcRenderer\.invoke\(INSTALL_LOCATION\.DISMISS_CHANNEL\);\s*\}/,
  );
  const host = await readFile(
    'apps/desktop/src/install-location-host.ts',
    'utf8',
  );
  assert.match(
    host,
    /ipcMain\.handle\(\s*INSTALL_LOCATION\.DISMISS_CHANNEL,\s*\(event\) => \{\s*if \(!trusted\(event\.senderFrame\)\)\s*throw new Error\('Unsupported install request\.'\);\s*session\.dismiss\(\);/,
  );
  assert.match(host, /return session\.prompt\(\)/);
  assert.match(
    host,
    /ipcMain\.removeHandler\(INSTALL_LOCATION\.DISMISS_CHANNEL\)/,
  );
});

void test('the install prompt session is created once per window, before the install handlers, so a reload keeps the dismissal', async () => {
  const host = await readFile(
    'apps/desktop/src/install-location-host.ts',
    'utf8',
  );
  assert.equal(host.split('installPromptSession(').length - 1, 1);
  const start = host.indexOf('export function registerInstallLocation(');
  assert.notEqual(start, -1);
  const register = host.slice(start);
  const created = register.indexOf(
    'const session = installPromptSession(deps);',
  );
  assert.notEqual(created, -1);
  assert.ok(created < register.indexOf('ipcMain.handle('));
});
