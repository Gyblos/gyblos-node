import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import ts from 'typescript';

function jsxNodes(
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

void test('the install prompt does not close while a run is pending', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/InstallLocationPrompt.tsx',
    'utf8',
  );
  assert.match(source, /if \(!pending\)/);
});

void test('the install prompt is mounted inside the desktop frame, so the shared dialog styles and theme apply', async () => {
  const renderer = await readFile('apps/desktop/src/renderer.tsx', 'utf8');
  assert.doesNotMatch(renderer, /InstallLocationPrompt/);
  const source = await readFile('apps/desktop/src/desktop-app.tsx', 'utf8');
  const file = ts.createSourceFile(
    'desktop-app.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const frames = jsxNodes(file, (node) =>
    node.openingElement.attributes.properties.some(
      (attribute) =>
        ts.isJsxAttribute(attribute) &&
        attribute.name.getText(file) === 'className' &&
        !!attribute.initializer &&
        attribute.initializer.getText(file).includes('desktop-frame'),
    ),
  );
  assert.equal(frames.length, 1);
  assert.match(frames[0]?.getText(file) ?? '', /<InstallLocationPrompt \/>/);
});
