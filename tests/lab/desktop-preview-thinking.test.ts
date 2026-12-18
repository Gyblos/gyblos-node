import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mock, test } from 'node:test';

const preview = new URL('../../lab/tools/desktop-preview/', import.meta.url);

async function view(name: string) {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const file = 'apps/desktop/src/ui/' + name + '.tsx';
  const source = await readFile(file, 'utf8');
  return transformBrand(source, file, 'apps/desktop') ?? source;
}

void test('the answer shows a thinking section between Activity and the answer text', async () => {
  const answer = await view('ChatAnswer');
  const activity = answer.indexOf('<TurnActivity');
  const thinking = answer.indexOf('<PreviewThinking');
  const text = answer.indexOf('<MessageText');
  assert.ok(activity > 0, 'Activity stays in place');
  assert.ok(thinking > activity, 'thinking follows Activity');
  assert.ok(text > thinking, 'thinking precedes the answer text');
});

void test('the composer thinking menu offers the declared levels, names them and states the cost', async () => {
  const menu = await view('ReasoningDropdown');
  assert.match(menu, /Thinking costs more output tokens\./);
  assert.match(menu, /support\.levels\.map\(/);
  const { previewReasoningName } =
    await import('../../lab/tools/desktop-preview/thinking');
  const { REASONING_LEVELS } = await import('@gyblos/protocol/constants');
  assert.equal(previewReasoningName(REASONING_LEVELS.OFF), 'Off');
  assert.equal(previewReasoningName(REASONING_LEVELS.LOW), 'Low');
  assert.equal(previewReasoningName(REASONING_LEVELS.MEDIUM), 'Medium');
  assert.equal(previewReasoningName(REASONING_LEVELS.HIGH), 'High');
});

void test('thinking is off by default wherever a catalog model can turn it off', async () => {
  const { MODEL_CATALOG } = await import('@gyblos/protocol/models');
  const { REASONING_LEVELS } = await import('@gyblos/protocol/constants');
  const switchable = MODEL_CATALOG.filter((model) =>
    model.reasoning?.levels.includes(REASONING_LEVELS.OFF),
  );
  assert.ok(switchable.length > 0);
  for (const model of switchable)
    assert.equal(
      model.reasoning?.defaultReasoning,
      REASONING_LEVELS.OFF,
      model.id,
    );
});

void test('the thinking disclosure is a kit component listed in the design catalog', async () => {
  const kit = await readFile(
    new URL('views/PreviewKit.tsx.preview', preview),
    'utf8',
  );
  const design = await readFile(new URL('DESIGN.md', preview), 'utf8');
  for (const name of ['PreviewDisclosure', 'PreviewThinking']) {
    assert.match(kit, new RegExp('export function ' + name + '\\b'), name);
    assert.match(design, new RegExp('\\| [^\\n]*`' + name + '`'), name);
  }
});

void test('the thinking clock counts whole seconds while live and reports the duration when finished', async () => {
  const { thinkingLabel } =
    await import('../../lab/tools/desktop-preview/thinking');
  const live = { live: true, startedAt: 1000, durationMs: null };
  assert.equal(thinkingLabel(live, 8400), 'Thinking… 7 s');
  const done = { live: false, startedAt: 1000, durationMs: 12400 };
  assert.equal(thinkingLabel(done, 99999), 'Thought for 12 s');
  const almost = { live: false, startedAt: 1000, durationMs: 11600 };
  assert.equal(thinkingLabel(almost, 99999), 'Thought for 11 s');
});

void test('a restore that never lands stops the streaming poll after its bound', async () => {
  const { pollPreviewUntil } =
    await import('../../lab/tools/desktop-preview/thinking');
  mock.timers.enable({ apis: ['setInterval'] });
  try {
    let checks = 0;
    pollPreviewUntil(
      () => {
        checks += 1;
        return false;
      },
      () => assert.fail('the restore never lands'),
      50,
      4,
    );
    mock.timers.tick(2000);
    assert.equal(checks, 4);
  } finally {
    mock.timers.reset();
  }
});

void test('output tokens split into thinking and answer only when the provider reported thinking tokens', async () => {
  const { previewOutputSplit } =
    await import('../../lab/tools/desktop-preview/thinking');
  assert.deepEqual(previewOutputSplit(1550, 1240), {
    thinking: 1240,
    answer: 310,
  });
  assert.deepEqual(previewOutputSplit(42, 0), { thinking: 0, answer: 42 });
  assert.equal(previewOutputSplit(1550, null), null);
  assert.equal(previewOutputSplit(null, 10), null);
  assert.equal(previewOutputSplit(10, 20), null);
});

void test('response details present output through the shared summary with the split', async () => {
  const metrics = await view('ResponseMetrics');
  assert.match(metrics, /DetailSummary/);
  assert.match(metrics, /previewOutputSplit/);
  assert.match(metrics, /Billed as output/);
});

void test('the preview answers include streaming, finished and long thinking examples', async () => {
  const { PREVIEW_ANSWER } =
    await import('../../lab/tools/desktop-preview/markdown-sample');
  assert.equal(PREVIEW_ANSWER.THINKING_STREAMING, 'thinking-streaming');
  assert.equal(PREVIEW_ANSWER.THINKING_DONE, 'thinking-done');
  assert.equal(PREVIEW_ANSWER.THINKING_LONG, 'thinking-long');
});

void test('announced network models carry their catalog id, so the composer thinking menu follows the catalog', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const file = 'apps/desktop/src/ui/announced-models.ts';
  const source = await readFile(file, 'utf8');
  const announced = transformBrand(source, file, 'apps/desktop') ?? source;
  assert.match(announced, /catalogId: previewCatalogId\(item\.modelId\)/);
  const { previewCatalogId } =
    await import('../../lab/tools/desktop-preview/thinking');
  assert.equal(previewCatalogId('qwen3-0.6b'), 'qwen3-0.6b');
  assert.equal(previewCatalogId('not-a-catalog-model'), undefined);
});

void test('the preview composer shows the thinking menu on the paid path as well', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const file = 'apps/desktop/src/ui/chat-send-state.ts';
  const source = await readFile(file, 'utf8');
  const sendState = transformBrand(source, file, 'apps/desktop') ?? source;
  assert.match(
    sendState,
    /thinking: chatReasoningChoice\(\s*\{ \.\.\.composerModel, catalogId: previewCatalogId\(composerModel\.id\) \},\s*props\.reasoning,\s*\),/,
  );
  assert.doesNotMatch(sendState, /thinking: usingX402/);
});
