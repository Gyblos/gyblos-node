import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { render } from '../../lab/tools/desktop-preview/preview-render';

void test('a consent broadcast stops the old tab without confirming a change for the wrong account or accepting a late reply', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-gateway-privacy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const page = fileURLToPath(
    new URL('../support/gateway-privacy-page.ts', import.meta.url),
  );
  const bundle = await build({
    stdin: {
      contents: [
        "import { act, createElement } from 'react';",
        "import { createRoot } from 'react-dom/client';",
        "import { PrivacyChoice, usePrivacy } from '@gyblos/gateway/privacy';",
        'import { run } from ' + JSON.stringify(page) + ';',
        "function Form(){ return createElement(PrivacyChoice,{value:usePrivacy(true,'7')}); }",
        'void run(act, node => {const root=createRoot(node);root.render(createElement(Form));return ()=>root.unmount()});',
      ].join('\n'),
      resolveDir: fileURLToPath(
        new URL('../../apps/gateway/', import.meta.url),
      ),
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
  });
  const file = join(root, 'probe.html');
  await writeFile(join(root, 'probe.js'), bundle.outputFiles[0]!.contents);
  await writeFile(
    file,
    '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="./probe.js"></script>',
  );
  const html = await render(join(root, 'browser'), pathToFileURL(file), 1024);
  const report = /id="consent-probe"[^>]*>(.*?)<\/script>/s.exec(html)?.[1];
  assert.ok(report, 'privacy probe completed');
  assert.deepEqual(JSON.parse(report), [
    { notice: true, disabled: true, writes: 0 },
    { original: 'true', current: 'false', sent: true },
    { original: 'true', unknown: true, reload: true },
    { original: 'false', unknown: true, reload: true, aborted: true },
    { original: 'true', current: 'false', sent: true },
    { body: { enabled: true, account: true }, reload: true },
    { body: { enabled: true, revision: 'membership-version' }, reload: true },
    { reload: false },
  ]);
});
