import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import {
  DevToolsSocket,
  protocolError,
  recordValue,
  requiredRecord,
} from '../../lab/tools/desktop-preview/devtools-socket';

const page = fileURLToPath(
  new URL('./desktop-transcript-scroll-page.ts', import.meta.url),
);
const desktop = fileURLToPath(new URL('../../apps/desktop/', import.meta.url));

const cssFiles = [
  'apps/desktop/src/mockup-base.css',
  'apps/desktop/src/ui/motion.css',
  'apps/desktop/src/ui/ui.css',
  'apps/desktop/src/ui/geometry.css',
  'apps/desktop/src/ui/chat.css',
  'apps/desktop/src/ui/buyer-design.css',
  'apps/desktop/src/ui/desktop-design.css',
];

const harnessCss = `
:root {
  --bg: #ffffff;
  --ink: #111111;
  --muted: #555555;
  --dim: #777777;
  --line: #dddddd;
  --subtle-line: #e7e7e7;
  --raised: #f3f3f3;
  --panel: #fafafa;
  --soft: #eef4ff;
  --editor: #f7f7f7;
  --accent: #4577ff;
  --accent-hover: #3165ee;
  --blue: #2855cc;
  --focus: #111111;
  --primary-ink: #ffffff;
}
html,
body,
#root {
  height: 100%;
}
body {
  margin: 0;
}
html .app.desktop-frame.probe-shell {
  display: flex;
  min-height: 0;
  flex-direction: column;
  width: 900px;
  height: 520px;
  margin: 0 auto;
}
html .app.desktop-frame.probe-shell .chat-page {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
`;

export type ProbeFiles = {
  cascade: string;
  page: string;
};

export async function command(
  devtools: DevToolsSocket,
  sessionId: string,
  method: string,
  params: Record<string, unknown>,
) {
  return requiredRecord(await devtools.send(method, params, sessionId));
}

export async function evaluate<T>(
  devtools: DevToolsSocket,
  sessionId: string,
  expression: string,
): Promise<T> {
  const response = await command(devtools, sessionId, 'Runtime.evaluate', {
    awaitPromise: true,
    expression,
    returnByValue: true,
  });
  if (response.exceptionDetails !== undefined) {
    throw new Error('DevTools evaluation failed');
  }
  const result = recordValue(response.result);
  if (!result) throw protocolError();
  if (!('value' in result)) {
    if (result.type === 'undefined') return undefined as T;
    throw protocolError();
  }
  return result.value as T;
}

export async function writeProbe(root: string): Promise<ProbeFiles> {
  const bundle = await build({
    stdin: {
      contents: [
        "import { createElement, useState } from 'react';",
        "import { createRoot } from 'react-dom/client';",
        "import { flushSync } from 'react-dom';",
        'import { startTranscriptScrollPage } from ' +
          JSON.stringify(page) +
          ';',
        'startTranscriptScrollPage({ createElement, createRoot, flushSync, useState });',
      ].join('\n'),
      resolveDir: desktop,
    },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
  });
  await writeFile(join(root, 'probe.js'), bundle.outputFiles[0]!.contents);
  const css = await Promise.all(cssFiles.map((file) => readFile(file, 'utf8')));
  const pageFile = join(root, 'probe.html');
  await writeFile(
    pageFile,
    `<!doctype html><meta charset="utf-8"><style>${css.join('\n')}\n${harnessCss}</style><body><div id="root"></div><script src="./probe.js"></script></body>`,
  );
  const chatCss = await readFile('apps/desktop/src/ui/chat.css', 'utf8');
  const cascade = join(root, 'cascade.html');
  await writeFile(
    cascade,
    '<!doctype html><meta charset="utf-8"><style>:root{--motion-enter:300ms;--motion-ease:ease}\n' +
      chatCss +
      '</style><div class="chat-transcript"><div class="chat-turn"><article class="chat-user-message">u</article><article class="chat-answer">a</article></div></div>',
  );
  return { cascade, page: pageFile };
}
