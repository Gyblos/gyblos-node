import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { zstdDecompressSync } from 'node:zlib';

import { tokenizerProfileLayout, type HomeEnvironment } from '@gyblos/config';
import { createModelTokenizer } from '@gyblos/engine-ollama';
import { renderDeepSeekV41Conversation } from '@gyblos/engine-ollama/deepseek-v41-encoding';
import {
  ensureModelTokenizer,
  modelTokenizer,
  prepareModelTokenizer,
} from '@gyblos/node/artifacts';
import { createBatchStreamOutput } from '@gyblos/node/batch-stream-output';
import { createSellerEngine } from '@gyblos/node/engine-registry';
import { recountedMeter } from '@gyblos/node/free-meter';
import { liveSellerOffer } from '@gyblos/node/seller-offers';
import {
  CONTROL_METERING_MODES,
  ENGINE_ERROR_CODES,
  ENGINE_KINDS,
  MODEL_CLASSIFICATIONS,
  MODEL_IDS,
  OFFER_PRICING_KINDS,
  REASONING_LEVELS,
  TOKENIZER_PROFILES,
} from '@gyblos/protocol/constants';
import { MODEL_CATALOG } from '@gyblos/protocol/models';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { assertTokenizerConformance } from './support/tokenizer-conformance';

const sha256 = (body: string | Buffer) =>
  createHash('sha256').update(body).digest('hex');

async function deepseekV41() {
  const entry = MODEL_CATALOG.find(
    (model) => model.id === MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  );
  assert.ok(entry?.tokenizer);
  const vectors = JSON.parse(
    await readFile('tests/fixtures/deepseek-v41-encoding-vectors.json', 'utf8'),
  );
  const compressed = await readFile(
    'tests/fixtures/deepseek-v41-tokenizer.json.zst',
  );
  return {
    pin: entry.tokenizer,
    vectors,
    artifacts: {
      tokenizer: zstdDecompressSync(compressed).toString('utf8'),
      config: await readFile(
        'tests/fixtures/deepseek-v41-tokenizer-config.json',
        'utf8',
      ),
    },
  };
}

async function writeDeepSeekV41Artifacts(
  environment: HomeEnvironment,
  pin: { meteringProfile: string },
  artifacts: Record<'tokenizer' | 'config', string>,
) {
  const layout = tokenizerProfileLayout(environment, pin.meteringProfile);
  await mkdir(layout.directory, { recursive: true });
  await writeFile(layout.files.tokenizer, artifacts.tokenizer);
  await writeFile(layout.files.config, artifacts.config);
}

void test('DeepSeek V4.1 pins its revision, artifacts and text-only metering profile', async () => {
  const { pin, vectors, artifacts } = await deepseekV41();
  assert.equal(pin.repository, 'deepseek-ai/DeepSeek-V4.1-Flash-1214');
  assert.equal(pin.revision, '1589ebaad349c28fa53ee02584ff0b48c1728522');
  assert.equal(pin.meteringProfile, TOKENIZER_PROFILES.DEEPSEEK_V41_TEXT);
  assert.equal(pin.sha256, sha256(artifacts.tokenizer));
  assert.equal(pin.configSha256, sha256(artifacts.config));
  assert.equal(pin.chatTemplateSha256, null);
  assert.equal(vectors.artifactSha256, pin.sha256);
  assert.equal(vectors.configSha256, pin.configSha256);
  assert.equal(
    vectors.encodingSha256,
    sha256(await readFile('tests/fixtures/deepseek-v41-encoding.py.txt')),
  );
  assert.equal(
    vectors.licenseSha256,
    sha256(await readFile('tests/fixtures/DeepSeek-V41-LICENSE')),
  );
});

void test('negative DeepSeek V4.1 conformance cases are explicit vector data', async () => {
  const { vectors } = await deepseekV41();
  const negatives = vectors.cases.filter(
    (item: { profileAccepted?: boolean }) => item.profileAccepted === false,
  );
  assert.deepEqual(
    negatives.map((item: { name: string }) => item.name),
    [
      'bos-control',
      'eos-control',
      'system-control',
      'user-control',
      'assistant-control',
      'think-start-control',
      'think-end-control',
      'dsml-control',
      'dsml-open-control',
      'dsml-close-control',
      'fullwidth-placeholder-control',
      'ascii-placeholder-control',
      'tool-result-control',
      'image-tag-control',
      'late-system',
    ],
  );
  assert.equal(
    negatives.every(
      (item: { profileError?: string }) =>
        typeof item.profileError === 'string',
    ),
    true,
  );
  assert.equal(
    vectors.cases.every(
      (item: { profileAccepted?: boolean; profileError?: string }) =>
        typeof item.profileAccepted === 'boolean' &&
        (item.profileAccepted || typeof item.profileError === 'string'),
    ),
    true,
  );
});

void test('DeepSeek V4.1 text renderer matches the encoding.py golden vectors exactly', async () => {
  const { vectors } = await deepseekV41();
  assert.equal(vectors.cases.length, 30);
  assertTokenizerConformance(vectors.cases, {
    render: renderDeepSeekV41Conversation,
  });
});

void test('DeepSeek V4.1 recount uses exact reference input and output token counts', async () => {
  const { pin, vectors, artifacts } = await deepseekV41();
  const meter = createModelTokenizer(artifacts, pin);
  assertTokenizerConformance(vectors.cases, {
    count: (messages) => meter.chat(messages),
  });
  for (const item of vectors.outputs)
    assert.equal(meter.count(item.text), item.outputTokens);
  assert.equal(meter.output, undefined);
  assert.equal(meter.stablePrefix, undefined);
});

void test('the DeepSeek V4.1 stream counter matches a full recount on every growing prefix', async () => {
  const { pin, artifacts } = await deepseekV41();
  const meter = createModelTokenizer(artifacts, pin);
  for (const sample of [
    'internationalization next x1999 omega ',
    'a\u0301 x \u0301y \u1100\u1161 a ',
    '<｜User｜> alpha beta </think> alpha ｜DSML｜ b ',
    'hola\u00a0mundo    \na \n \r\n b \ta ',
    "中文 abc नमस्ते z 🙂 x we're 3.14 = 2 ",
    'x !!\n\n a ; b _c 12345 678 #a /b c, d  e ',
  ]) {
    const counter = meter.streamCounter?.();
    assert.ok(counter);
    let text = '';
    for (const char of sample + sample) {
      text += char;
      assert.equal(counter.count(text), meter.count(text), text);
    }
    assert.equal(counter.count('internationa'), meter.count('internationa'));
  }
});

void test('a long DeepSeek V4.1 answer is not recounted from the start on every delta', async () => {
  const { pin, artifacts } = await deepseekV41();
  const meter = recountedMeter(createModelTokenizer(artifacts, pin));
  let whole = 0;
  const output = createBatchStreamOutput(
    { ...meter, streamed: (text) => (whole++, meter.streamed(text)) },
    8192,
    new AbortController().signal,
    async () => {},
  );
  for (let index = 0; index < 4096; index++) await output.onText('word ');
  assert.equal(whole, 0);
  await assert.rejects(
    async () => {
      for (let index = 0; index < 4096; index++) await output.onText('word ');
    },
    { code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED },
  );
});

void test('DeepSeek V4.1 refuses unsupported input with the engine rejection code', () => {
  for (const messages of [
    [],
    [{ role: 'user' as const, content: '<think>' }],
    [
      { role: 'user' as const, content: 'one' },
      { role: 'system' as const, content: 'late' },
    ],
    [{ role: 'user' as const, content: 'a'.repeat(3_000_000) }],
  ])
    assert.throws(() => renderDeepSeekV41Conversation(messages), {
      code: ENGINE_ERROR_CODES.REJECTED,
    });
});

void test('DeepSeek V4.1 recount refuses tools, vision and template-control input', async () => {
  const { pin, artifacts } = await deepseekV41();
  const meter = createModelTokenizer(artifacts, pin);
  const messages = [{ role: 'user' as const, content: 'hello' }];
  assert.throws(
    () =>
      meter.chat(messages, [
        { name: 'lookup', parameters: '{"type":"object"}' },
      ]),
    /Unsupported/,
  );
  assert.throws(
    () =>
      meter.chat([
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call', name: 'lookup', arguments: '{}' }],
        },
        messages[0]!,
      ]),
    /Unsupported/,
  );
  for (const content of [
    '<｜deepseek_image｜>',
    '<image>image.png</image>',
    '<tool_result>value</tool_result>',
    '<｜User｜>',
    '<｜Assistant｜>',
    '<think>',
    '</think>',
    '｜DSML｜',
    '<dsml:',
    '</dsml:',
  ])
    assert.throws(
      () => meter.chat([{ role: 'user', content }]),
      /Unsupported content/,
    );
  const tokenizerJson = JSON.parse(artifacts.tokenizer);
  for (const token of tokenizerJson.added_tokens)
    assert.throws(
      () =>
        meter.chat([
          { role: 'user', content: `before ${token.content} after` },
        ]),
      /Unsupported content/,
    );
  assert.throws(() => renderDeepSeekV41Conversation([]), /No messages/);
  assert.throws(
    () =>
      renderDeepSeekV41Conversation([
        { role: 'user', content: 'one' },
        { role: 'system', content: 'late' },
        { role: 'user', content: 'two' },
      ]),
    /beginning/,
  );
});

void test('prepareModelTokenizer downloads and verifies every pinned DeepSeek V4.1 artifact', async (t) => {
  const { pin, vectors, artifacts } = await deepseekV41();
  const home = await mkdtemp(join(tmpdir(), 'gyblos-deepseek-download-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: home };
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith('/tokenizer.json'))
      return new Response(artifacts.tokenizer);
    if (url.endsWith('/tokenizer_config.json'))
      return new Response(artifacts.config);
    throw new Error('Unexpected download');
  });
  const meter = await prepareModelTokenizer(
    environment,
    MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  );
  const prefix = `https://huggingface.co/${pin.repository}/resolve/${pin.revision}/`;
  assert.deepEqual(urls, [
    `${prefix}tokenizer.json`,
    `${prefix}tokenizer_config.json`,
  ]);
  assert.equal(
    meter.chat(vectors.cases[0]!.messages),
    vectors.cases[0]!.inputTokens,
  );
  const layout = tokenizerProfileLayout(environment, pin.meteringProfile);
  assert.equal(sha256(await readFile(layout.files.tokenizer)), pin.sha256);
});

void test('modelTokenizer loads the DeepSeek V4.1 artifacts from their profile directory', async (t) => {
  const { pin, vectors, artifacts } = await deepseekV41();
  const home = await mkdtemp(join(tmpdir(), 'gyblos-deepseek-tokenizer-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: home };
  await writeDeepSeekV41Artifacts(environment, pin, artifacts);
  const meter = await modelTokenizer(
    environment,
    MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  );
  assert.equal(
    meter.chat(vectors.cases[0]!.messages),
    vectors.cases[0]!.inputTokens,
  );
});

void test('ensureModelTokenizer refuses a corrupt DeepSeek artifact when another is missing', async (t) => {
  const { pin, artifacts } = await deepseekV41();
  const home = await mkdtemp(join(tmpdir(), 'gyblos-deepseek-corrupt-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: home };
  const layout = tokenizerProfileLayout(environment, pin.meteringProfile);
  await mkdir(layout.directory, { recursive: true });
  await writeFile(layout.files.tokenizer, artifacts.tokenizer);
  await writeFile(layout.files.config, 'corrupt');
  const fetched = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Unexpected download');
  });
  await assert.rejects(
    ensureModelTokenizer(environment, MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214),
    /hash mismatch/,
  );
  assert.equal(fetched.mock.callCount(), 0);
  assert.equal(await readFile(layout.files.config, 'utf8'), 'corrupt');
});

void test('an openai seller offer loads the DeepSeek V4.1 tokenizer for DeepSeek V4.1 Flash', async (t) => {
  const { pin, vectors, artifacts } = await deepseekV41();
  const home = await mkdtemp(join(tmpdir(), 'gyblos-deepseek-seller-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: home };
  await writeDeepSeekV41Artifacts(environment, pin, artifacts);
  const settings = {
    offer: {
      modelId: MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
      reasoning: [REASONING_LEVELS.OFF],
      kind: OFFER_PRICING_KINDS.PAID,
      prices: { inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' },
    },
    engine: {
      index: 0,
      model: {
        kind: MODEL_CLASSIFICATIONS.CATALOG,
        id: MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
        requested: MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
      },
      engine: {
        kind: ENGINE_KINDS.OPENAI,
        url: 'http://127.0.0.1:1234/v1',
        contextTokens: 1_048_576,
      },
      reasoning: [REASONING_LEVELS.OFF],
    },
  } as const;
  const prepared = createSellerEngine(settings.engine, {
    fetch: globalThis.fetch,
    environment,
  });
  if (prepared.metering.mode !== CONTROL_METERING_MODES.RECOUNTED)
    assert.fail('DeepSeek V4.1 Flash was not recounted');
  const meter = await prepared.metering.tokenizer();
  assert.equal(
    meter.chat(vectors.cases[0]!.messages),
    vectors.cases[0]!.inputTokens,
  );
  const live = await liveSellerOffer(
    {
      settings,
      prepared,
      model: { name: 'synthetic-deepseek-v41', contextTokens: 1_048_576 },
      offerExpiresAt: Date.now() + 60_000,
    },
    {
      snapshot: async () => {
        throw new Error('memory not observable');
      },
    },
  );
  assert.equal(prepared.engine.supportsTools?.(), true);
  assert.equal(live.tools, false);
});
