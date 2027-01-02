import assert from 'node:assert/strict';
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { render } from '../../lab/tools/desktop-preview/preview-render';

const SLOW_LOAD_MS = 1000;

async function startupCopy(temporary: string, output: string, scripts: string) {
  const folder = await mkdtemp(resolve(temporary, 'startup-'));
  await cp(resolve(output, 'desktop'), folder, { recursive: true });
  const index = resolve(folder, 'index.html');
  const html = await readFile(index, 'utf8');
  await cp(resolve(output, 'preview.js'), resolve(folder, 'preview.js'));
  await writeFile(index, html.replace('</body>', scripts + '</body>'));
  return { folder, index };
}

export async function slowStartupPage(temporary: string, output: string) {
  const { folder, index } = await startupCopy(
    temporary,
    output,
    '<script src="./preview.js"></script>',
  );
  const assets = resolve(folder, 'assets');
  const name = (await readdir(assets)).find((file) =>
    /^buyer-view-.*\.js$/.test(file),
  );
  assert.ok(name);
  const view = resolve(assets, name);
  const source = await readFile(view, 'utf8');
  const slow = source.replace(
    /import\((["'`])\.\/desktop-app-[^"'`]+\1\)/,
    (load) =>
      `new Promise((done) => setTimeout(done, ${SLOW_LOAD_MS})).then(() => ${load})`,
  );
  assert.notEqual(slow, source);
  await writeFile(view, slow);
  return render(resolve(folder, 'browser'), pathToFileURL(index), 1024);
}

export async function startupPage(
  temporary: string,
  output: string,
  broken: boolean,
) {
  const { folder, index } = await startupCopy(
    temporary,
    output,
    '<script src="./preview.js"></script><script src="./probe.js"></script>',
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
