import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build, type Plugin } from 'esbuild';

import { render } from '../../lab/tools/desktop-preview/preview-render';
import { CHAT_STREAM } from '../support/desktop-chat-stream-case';

const PAGE_WIDTH = 1024;
const CLEANUP_RETRIES = 10;
const CLEANUP_RETRY_MS = 100;
const P95 = 0.95;
const MEDIAN = 0.5;
const DECIMALS = 2;
const PARSES_PER_BODY = 1;
const COUNTED = 'counted';
const page = fileURLToPath(
  new URL('../support/desktop-chat-stream-page.ts', import.meta.url),
);
const desktop = fileURLToPath(new URL('../../apps/desktop/', import.meta.url));
const tally = (key: string) => `globalThis.${CHAT_STREAM.COUNTER}.${key} += 1;`;
const WRAPPERS: Partial<Record<string, string>> = {
  'remark-parse': `
    import parse from 'remark-parse';
    export default function counted(options) {
      parse.call(this, options);
      const parser = this.parser;
      this.parser = (...input) => { ${tally('parses')} return parser(...input); };
    }`,
  'react-markdown': `
    import Markdown from 'react-markdown';
    export default function Counted(props) {
      ${tally('bodies')}
      return Markdown(props);
    }`,
};

const counting: Plugin = {
  name: COUNTED,
  setup(plugin) {
    plugin.onResolve(
      { filter: /^(remark-parse|react-markdown)$/ },
      ({ path, namespace, resolveDir }) =>
        namespace === COUNTED
          ? undefined
          : { path, namespace: COUNTED, pluginData: resolveDir },
    );
    plugin.onLoad(
      { filter: /.*/, namespace: COUNTED },
      ({ path, pluginData }) => ({
        contents: WRAPPERS[path],
        resolveDir: String(pluginData),
      }),
    );
  },
};

type Sample = { ms: number; parses: number; bodies: number };
type Run = {
  mounted: Sample;
  deltas: Sample[];
  unchanged: Sample;
  completed: Sample;
  copied: Sample;
  copiedLabels: number;
  replaced: Sample;
  replacedBody: string;
  finishedKept: boolean;
  streamed: string;
};

async function run(root: string): Promise<Run> {
  const stub = join(root, 'node-stub.cjs');
  await writeFile(stub, 'module.exports = {};');
  const bundle = await build({
    stdin: {
      contents: [
        "import { createElement } from 'react';",
        "import { flushSync } from 'react-dom';",
        "import { createRoot } from 'react-dom/client';",
        'import { startChatStreamPage } from ' + JSON.stringify(page) + ';',
        'startChatStreamPage({ createElement, createRoot, flushSync });',
      ].join('\n'),
      resolveDir: desktop,
    },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    platform: 'browser',
    alias: { 'node:os': stub, 'node:path': stub },
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [counting],
    logLevel: 'error',
  });
  await writeFile(join(root, 'probe.js'), bundle.outputFiles[0]!.contents);
  const file = join(root, 'probe.html');
  await writeFile(
    file,
    '<!doctype html><meta charset="utf-8"><body><div id="root"></div><script src="./probe.js"></script></body>',
  );
  const html = await render(
    join(root, 'browser'),
    pathToFileURL(file),
    PAGE_WIDTH,
  );
  const match = new RegExp(
    'id="' + CHAT_STREAM.RESULT_ID + '">(.*?)</script>',
    's',
  ).exec(html);
  assert.ok(match?.[1], 'the page finished');
  return JSON.parse(match[1]);
}

function percentile(values: number[], share: number) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor((sorted.length - 1) * share)]!.toFixed(DECIMALS);
}

const work = ({ parses, bodies }: Sample) => ({ parses, bodies });
const answers = (count: number) => ({
  parses: count * PARSES_PER_BODY,
  bodies: count,
});

void test('a streamed delta reparses only the streaming answer, never finished ones', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-chat-stream-'));
  t.after(() =>
    rm(root, {
      recursive: true,
      force: true,
      maxRetries: CLEANUP_RETRIES,
      retryDelay: CLEANUP_RETRY_MS,
    }),
  );
  const result = await run(root);
  const times = result.deltas.map((delta) => delta.ms);
  t.diagnostic(
    `${CHAT_STREAM.FINISHED_ANSWERS} finished answers, ${result.deltas.length} deltas: ` +
      `${result.deltas[0]!.parses} parses and ${result.deltas[0]!.bodies} answer renders per delta, ` +
      `median ${percentile(times, MEDIAN)} ms, p95 ${percentile(times, P95)} ms per delta`,
  );
  assert.deepEqual(
    work(result.mounted),
    answers(CHAT_STREAM.FINISHED_ANSWERS + 1),
  );
  assert.equal(result.deltas.length, CHAT_STREAM.DELTAS);
  for (const delta of result.deltas) assert.deepEqual(work(delta), answers(1));
  assert.equal(result.finishedKept, true);
  assert.equal(
    result.streamed.match(/<strong>growing<\/strong>/g)?.length,
    CHAT_STREAM.DELTAS + 1,
  );
  assert.deepEqual(work(result.unchanged), answers(0));
  assert.deepEqual(work(result.completed), answers(1));
  assert.deepEqual(work(result.copied), answers(0));
  assert.equal(result.copiedLabels, 1);
  assert.deepEqual(work(result.replaced), answers(1));
  assert.match(result.replacedBody, /Replaced answer/);
});
