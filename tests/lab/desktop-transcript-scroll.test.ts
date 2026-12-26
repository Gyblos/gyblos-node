import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { render } from '../../lab/tools/desktop-preview/preview-render';
import { TRANSCRIPT_SCROLL_RESULT_ID } from '../support/desktop-transcript-scroll-case';

const PAGE_WIDTH = 900;
const CLEANUP_RETRIES = 10;
const CLEANUP_RETRY_MS = 100;
const page = fileURLToPath(
  new URL('../support/desktop-transcript-scroll-page.ts', import.meta.url),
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
  width: 720px;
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

type FocusMetrics = {
  allowance: number;
  bottomSlack: number;
  focusVisible: boolean;
  leftSlack: number;
  rightSlack: number;
  userRightDelta: number;
};
type Sample = { bottom: number; height: number; label: string; top: number };
type SpacingMetrics = {
  answerLeftDelta: number;
  firstUserTopDelta: number;
  interTurnGap: number;
  lastAnswerBottomDelta: number;
};
type ProbeResult = {
  error?: string;
  answer: FocusMetrics;
  final: Sample;
  initialLastAnimations: number;
  preGrowthBottom: number;
  reduced: boolean;
  samples: Sample[];
  spacing: SpacingMetrics;
  turn20AfterReveal: number;
  user: FocusMetrics;
};

async function run(root: string, reduceMotion = false): Promise<ProbeResult> {
  const bundle = await build({
    stdin: {
      contents: [
        "import { createElement } from 'react';",
        "import { createRoot } from 'react-dom/client';",
        "import { flushSync } from 'react-dom';",
        'import { startTranscriptScrollPage } from ' +
          JSON.stringify(page) +
          ';',
        'startTranscriptScrollPage({ createElement, createRoot, flushSync });',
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
  const file = join(root, 'probe.html');
  await writeFile(
    file,
    `<!doctype html><meta charset="utf-8"><style>${css.join('\n')}\n${harnessCss}</style><body><div id="root"></div><script src="./probe.js"></script></body>`,
  );
  const html = await render(
    join(root, 'browser'),
    pathToFileURL(file),
    PAGE_WIDTH,
    reduceMotion,
  );
  const match = new RegExp(
    'id="' + TRANSCRIPT_SCROLL_RESULT_ID + '">(.*?)</script>',
    's',
  ).exec(html);
  assert.ok(match?.[1], 'the page finished');
  return JSON.parse(match[1]);
}

const shared = new Map<boolean, Promise<ProbeResult>>();

function probe(reduceMotion = false) {
  let current = shared.get(reduceMotion);
  current ??= (async () => {
    const root = await mkdtemp(join(tmpdir(), 'gyblos-transcript-scroll-'));
    try {
      return await run(root, reduceMotion);
    } finally {
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: CLEANUP_RETRIES,
        retryDelay: CLEANUP_RETRY_MS,
      });
    }
  })();
  shared.set(reduceMotion, current);
  return current;
}

function sample(result: ProbeResult, label: string) {
  const found = result.samples.find((item) => item.label === label);
  assert.ok(found, `missing ${label} sample`);
  return found;
}

void test('content-visible transcript turns keep focus rings inside paint containment without moving content', async () => {
  const result = await probe();
  assert.equal(result.error, undefined);
  assert.equal(result.user.focusVisible, true);
  assert.equal(result.answer.focusVisible, true);
  assert.ok(
    result.user.rightSlack >= -0.01,
    `user action right ring slack ${result.user.rightSlack}`,
  );
  assert.ok(
    result.answer.leftSlack >= -0.01,
    `answer action left ring slack ${result.answer.leftSlack}`,
  );
  assert.ok(
    result.answer.bottomSlack >= -0.01,
    `answer action bottom ring slack ${result.answer.bottomSlack}`,
  );
  assert.ok(
    Math.abs(result.user.userRightDelta) <= 0.5,
    `user right edge moved ${result.user.userRightDelta}`,
  );
  assert.ok(
    Math.abs(result.spacing.answerLeftDelta) <= 0.5,
    `answer left edge moved ${result.spacing.answerLeftDelta}`,
  );
  assert.ok(
    Math.abs(result.spacing.firstUserTopDelta) <= 0.5,
    `first user top edge moved ${result.spacing.firstUserTopDelta}`,
  );
  assert.ok(
    Math.abs(result.spacing.interTurnGap - 32) <= 0.5,
    `inter-turn gap ${result.spacing.interTurnGap}`,
  );
  assert.ok(
    Math.abs(result.spacing.lastAnswerBottomDelta) <= 0.5,
    `last answer bottom edge moved ${result.spacing.lastAnswerBottomDelta}`,
  );
});

void test('a smooth Latest jump is not completed instantly by transcript resize corrections', async (t) => {
  const result = await probe();
  t.diagnostic(
    `smooth samples 60 ms=${sample(result, '60ms').top}, 150 ms=${sample(result, '150ms').top}, final ${result.final.top}/${result.final.bottom}`,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.reduced, false);
  const first = sample(result, '60ms');
  const later = sample(result, '150ms');
  assert.ok(
    first.top > 0 || later.top > 0,
    `smooth jump did not start: ${JSON.stringify(result.samples)}`,
  );
  assert.ok(
    first.top < result.final.bottom - 100,
    `60 ms sample reached bottom ${first.top} of ${result.final.bottom}`,
  );
  assert.ok(
    later.top < result.final.bottom - 100,
    `150 ms sample reached bottom ${later.top} of ${result.final.bottom}`,
  );
  assert.ok(
    Math.abs(result.final.top - result.final.bottom) <= 1,
    `final top ${result.final.top}, bottom ${result.final.bottom}: ${JSON.stringify(result.samples)}`,
  );
});

void test('old offscreen turns do not entrance-animate when first revealed', async () => {
  const result = await probe();
  assert.equal(result.error, undefined);
  assert.ok(
    result.initialLastAnimations > 0,
    'the initially visible latest turn did not animate',
  );
  assert.equal(result.turn20AfterReveal, 0);
});

void test('a reduced-motion Latest jump stays instant while resize corrections keep the bottom', async () => {
  const result = await probe(true);
  assert.equal(result.error, undefined);
  assert.equal(result.reduced, true);
  const first = sample(result, '0ms');
  assert.ok(
    Math.abs(first.top - result.preGrowthBottom) <= 1,
    `0ms reduced-motion top ${first.top}, pre-growth bottom ${result.preGrowthBottom}`,
  );
  const corrected = sample(result, '60ms');
  assert.ok(
    Math.abs(corrected.top - corrected.bottom) <= 1,
    `60ms reduced-motion top ${corrected.top}, bottom ${corrected.bottom}`,
  );
  assert.ok(
    Math.abs(result.final.top - result.final.bottom) <= 1,
    `final reduced-motion top ${result.final.top}, bottom ${result.final.bottom}`,
  );
});
