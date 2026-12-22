import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mock, test } from 'node:test';

const preview = new URL('../../lab/tools/desktop-preview/', import.meta.url);

async function transformed(file: string) {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const source = await readFile(file, 'utf8');
  return transformBrand(source, file, 'apps/desktop') ?? source;
}

async function view(name: string) {
  return transformed('apps/desktop/src/ui/' + name + '.tsx');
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

void test('the cost hint appears only in a menu whose model can think', async () => {
  const menu = await view('ReasoningDropdown');
  assert.match(
    menu,
    /support\.levels\.some\(\(level\) => level !== REASONING_LEVELS\.OFF\) && \(/,
  );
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
  const announced = await transformed(
    'apps/desktop/src/ui/announced-models.ts',
  );
  assert.match(announced, /catalogId: previewCatalogId\(item\.modelId\)/);
  const { previewCatalogId } =
    await import('../../lab/tools/desktop-preview/thinking');
  assert.equal(previewCatalogId('qwen3-0.6b'), 'qwen3-0.6b');
  assert.equal(previewCatalogId('not-a-catalog-model'), undefined);
});

void test('the composer takes its model and thinking level from the thinking choice on every path, paid included', async () => {
  const sendState = await transformed('apps/desktop/src/ui/chat-send-state.ts');
  assert.match(
    sendState,
    /const shown = previewThinkingChoice\(composerModel, props\.reasoning, window\.location\.search\);/,
  );
  assert.match(
    sendState,
    /composerModel: shown\.model,\s*thinking: chatReasoningChoice\(shown\.model, shown\.selection\),/,
  );
  assert.doesNotMatch(sendState, /thinking: usingX402/);
});

void test('the menu reads the preview support table, so the demo levels reach the composer', async () => {
  const reasoning = await transformed('apps/desktop/src/ui/chat-reasoning.ts');
  assert.match(
    reasoning,
    /const support = previewReasoningSupport\(model\.catalogId\);/,
  );
  assert.doesNotMatch(reasoning, /MODEL_CATALOG\.find/);
});

void test('during a thinking answer the composer shows the level that request uses, in streaming, finished and the open menu', async () => {
  const { previewThinkingChoice, PREVIEW_THINKING_MODEL } =
    await import('../../lab/tools/desktop-preview/thinking');
  const { REASONING_LEVELS } = await import('@gyblos/protocol/constants');
  const qwen = {
    id: 'qwen3-0.6b',
    name: 'qwen3-0.6b',
    free: true,
    input: 0,
    output: 0,
  };
  for (const answer of [
    'thinking-streaming',
    'thinking-done',
    'thinking-long',
  ]) {
    const choice = previewThinkingChoice(
      qwen,
      null,
      '?screen=chat&answer=' + answer,
    );
    assert.equal(choice.model.id, PREVIEW_THINKING_MODEL.id, answer);
    assert.deepEqual(choice.selection, {
      modelId: PREVIEW_THINKING_MODEL.id,
      level: REASONING_LEVELS.HIGH,
    });
  }
  const picked = previewThinkingChoice(
    qwen,
    { modelId: PREVIEW_THINKING_MODEL.id, level: REASONING_LEVELS.OFF },
    '?screen=chat&answer=thinking-done',
  );
  assert.deepEqual(picked.selection, {
    modelId: PREVIEW_THINKING_MODEL.id,
    level: REASONING_LEVELS.HIGH,
  });
});

void test('a catalog model that can only be off gets no thinking menu, while a recounted offer keeps an Off-only menu', async () => {
  const { previewReasoningSupport } =
    await import('../../lab/tools/desktop-preview/thinking');
  const { MODEL_IDS } = await import('@gyblos/protocol/constants');
  assert.equal(previewReasoningSupport(MODEL_IDS.LLAMA_3_3_70B), null);
  assert.notEqual(previewReasoningSupport(MODEL_IDS.QWEN3_0_6B), null);
});

void test('outside the thinking answers the composer keeps its own model and selection', async () => {
  const { previewThinkingChoice } =
    await import('../../lab/tools/desktop-preview/thinking');
  const qwen = {
    id: 'qwen3-0.6b',
    name: 'qwen3-0.6b',
    free: true,
    input: 0,
    output: 0,
  };
  const plain = previewThinkingChoice(qwen, null, '?screen=chat');
  assert.equal(plain.model.id, 'qwen3-0.6b');
  assert.equal(plain.model.catalogId, 'qwen3-0.6b');
  assert.equal(plain.selection, null);
});

void test('the thinking demo is a paid declared GLM offer, and recounted offers can only be off', async () => {
  const { PREVIEW_THINKING_MODEL, previewReasoningSupport } =
    await import('../../lab/tools/desktop-preview/thinking');
  const { MODEL_IDS, REASONING_LEVELS } =
    await import('@gyblos/protocol/constants');
  assert.equal(PREVIEW_THINKING_MODEL.catalogId, MODEL_IDS.GLM_5_3_FLASH);
  assert.equal(PREVIEW_THINKING_MODEL.free, false);
  assert.deepEqual(previewReasoningSupport(MODEL_IDS.GLM_5_3_FLASH), {
    levels: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
    defaultReasoning: REASONING_LEVELS.OFF,
  });
  assert.deepEqual(previewReasoningSupport(MODEL_IDS.QWEN3_0_6B), {
    levels: [REASONING_LEVELS.OFF],
    defaultReasoning: REASONING_LEVELS.OFF,
  });
  assert.equal(previewReasoningSupport(undefined), null);
  assert.deepEqual(previewReasoningSupport(MODEL_IDS.DEEPSEEK_V4_1_FLASH), {
    levels: [REASONING_LEVELS.OFF],
    defaultReasoning: REASONING_LEVELS.OFF,
  });
});

void test('thinking turns carry a settled, non-zero cost in USDC', async () => {
  const { PREVIEW_THINKING_COST } =
    await import('../../lab/tools/desktop-preview/thinking');
  for (const amount of [
    PREVIEW_THINKING_COST.SHORT,
    PREVIEW_THINKING_COST.LONG,
  ]) {
    assert.match(amount, /^(0|[1-9][0-9]*)\.[0-9]{1,6}$/);
    assert.ok(Number(amount) > 0, amount);
  }
  const seeds = await readFile(
    new URL('../../lab/tools/desktop-preview/chat-seed.ts', import.meta.url),
    'utf8',
  );
  assert.match(
    seeds,
    /export function seedThinkingAnswer\(\s*chat: ChatController,\s*sessionId: string,/,
  );
  assert.match(seeds, /amount: PREVIEW_THINKING_COST\.SHORT/);
  assert.match(seeds, /amount: PREVIEW_THINKING_COST\.LONG/);
  const host = await readFile(
    new URL('../../lab/tools/desktop-preview/host.ts', import.meta.url),
    'utf8',
  );
  assert.match(host, /seedThinkingAnswer\(\s*conversations,\s*sessionId,/);
});
