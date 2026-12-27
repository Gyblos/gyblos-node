import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { zstdDecompressSync } from 'node:zlib';

import { tokenizerProfileLayout, type HomeEnvironment } from '@gyblos/config';
import { createModelTokenizer } from '@gyblos/engine-ollama';
import { renderQwen36Conversation } from '@gyblos/engine-ollama/qwen36-template';
import {
  ensureModelTokenizer,
  modelTokenizer,
  prepareModelTokenizer,
} from '@gyblos/node/artifacts';
import { createBatchStreamOutput } from '@gyblos/node/batch-stream-output';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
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

async function qwen36() {
  const entry = MODEL_CATALOG.find(
    (model) => model.id === MODEL_IDS.QWEN3_6_35B_A3B,
  );
  assert.ok(entry?.tokenizer);
  const vectors = JSON.parse(
    await readFile('tests/fixtures/qwen36-chat-template-vectors.json', 'utf8'),
  );
  const compressed = await readFile('tests/fixtures/qwen36-tokenizer.json.zst');
  return {
    pin: entry.tokenizer,
    vectors,
    artifacts: {
      tokenizer: zstdDecompressSync(compressed).toString('utf8'),
      config: await readFile(
        'tests/fixtures/qwen36-tokenizer-config.json',
        'utf8',
      ),
      chatTemplate: await readFile(
        'tests/fixtures/qwen36-chat-template.jinja',
        'utf8',
      ),
    },
  };
}

async function writeQwen36Artifacts(
  environment: HomeEnvironment,
  pin: { meteringProfile: string },
  artifacts: Record<'tokenizer' | 'config' | 'chatTemplate', string>,
) {
  const layout = tokenizerProfileLayout(environment, pin.meteringProfile);
  await mkdir(layout.directory, { recursive: true });
  await writeFile(layout.files.tokenizer, artifacts.tokenizer);
  await writeFile(layout.files.config, artifacts.config);
  await writeFile(layout.files.chatTemplate, artifacts.chatTemplate);
}

void test('Qwen3.6 pins its revision, artifacts and text-only metering profile', async () => {
  const { pin, vectors, artifacts } = await qwen36();
  assert.equal(pin.repository, 'Qwen/Qwen3.6-35B-A3B');
  assert.equal(pin.revision, '345d467b117d1fd5eda9b879a5988de9ae5f47a7');
  assert.equal(pin.meteringProfile, TOKENIZER_PROFILES.QWEN3_6_TEXT);
  assert.equal(pin.sha256, sha256(artifacts.tokenizer));
  assert.equal(pin.configSha256, sha256(artifacts.config));
  assert.equal(pin.chatTemplateSha256, sha256(artifacts.chatTemplate));
  assert.equal(vectors.artifactSha256, pin.sha256);
  assert.equal(vectors.configSha256, pin.configSha256);
  assert.equal(vectors.chatTemplateSha256, pin.chatTemplateSha256);
  assert.equal(
    vectors.licenseSha256,
    sha256(await readFile('tests/fixtures/Qwen36-LICENSE')),
  );
});

void test('negative Qwen3.6 conformance cases are explicit vector data', async () => {
  const { vectors } = await qwen36();
  const negatives = vectors.cases.filter(
    (item: { profileAccepted?: boolean }) => item.profileAccepted === false,
  );
  assert.deepEqual(
    negatives.map((item: { name: string }) => item.name),
    ['tool-response-shaped-user', 'tool-response-then-new-query'],
  );
  assert.equal(
    negatives.every(
      (item: { profileError?: string }) =>
        item.profileError === 'Unsupported content',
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

void test('Qwen3.6 text renderer matches the Hugging Face golden vectors exactly', async () => {
  const { vectors } = await qwen36();
  assert.equal(vectors.cases.length, 15);
  assertTokenizerConformance(vectors.cases, {
    render: renderQwen36Conversation,
  });
});

void test('Qwen3.6 recount uses exact reference input and output token counts', async () => {
  const { pin, vectors, artifacts } = await qwen36();
  const meter = createModelTokenizer(artifacts, pin);
  assertTokenizerConformance(vectors.cases, {
    count: (messages) => meter.chat(messages),
  });
  for (const item of vectors.outputs)
    assert.equal(meter.count(item.text), item.outputTokens);
  assert.equal(meter.output, undefined);
  assert.equal(meter.stablePrefix, undefined);
  assert.throws(
    () => createModelTokenizer({ ...artifacts, config: 'corrupt' }, pin),
    {
      code: ENGINE_ERROR_CODES.INVALID_RESPONSE,
      message: /hash mismatch/,
    },
  );
});

void test('the Qwen3.6 stream counter matches a full recount on every growing prefix', async () => {
  const { pin, artifacts } = await qwen36();
  const meter = createModelTokenizer(artifacts, pin);
  for (const pieces of [
    ['internationa', 'lization ', 'next ', 'x1', '999 ', 'omega '],
    ['a', '\u0301 ', 'x ', '\u0301', 'y ', '\u1100', '\u1161 a '],
    ['<|im_start', '|> alpha ', 'beta ', '</think', '> alpha ', 'beta '],
    ['hola\u00a0', 'mundo  ', '  \n', 'a \n ', '\r\n b ', '\ta '],
    [
      '中文',
      ' abc ',
      'नमस्ते ',
      'z ',
      '🙂',
      ' x ',
      "we'",
      're ',
      '3.14 ',
      '= 2 ',
    ],
  ]) {
    const counter = meter.streamCounter?.();
    assert.ok(counter);
    let text = '';
    for (const piece of [...pieces, ...pieces])
      for (const char of piece) {
        text += char;
        assert.equal(counter.count(text), meter.count(text), text);
      }
    assert.equal(counter.count('internationa'), meter.count('internationa'));
  }
});

void test('a long Qwen3.6 answer is not recounted from the start on every delta', async () => {
  const { pin, artifacts } = await qwen36();
  const tokenizer = createModelTokenizer(artifacts, pin);
  const meter = recountedMeter(tokenizer);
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

void test('long whitespace inside a Qwen3.6 message is trimmed in linear time', () => {
  const spaces = ' '.repeat(200_000);
  const started = performance.now();
  const rendered = renderQwen36Conversation([
    { role: 'user', content: `\u3000a${spaces}a\x1c\n` },
  ]);
  assert.ok(performance.now() - started < 2000);
  assert.ok(rendered.includes(`user\na${spaces}a<|im_end|>`));
});

void test('Qwen3.6 recount refuses tools and template-control input', async () => {
  const { pin, artifacts } = await qwen36();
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
    '<|im_end|>',
    '<think>hidden</think>',
    '<tool_call>',
    '</tool_call>',
    '<tool_response>',
    '</tool_response>',
  ]) {
    if (content.startsWith('<tool') || content.startsWith('</tool'))
      assert.equal(meter.count(content), 1, content);
    assert.throws(
      () => meter.chat([{ role: 'user', content }]),
      /Unsupported content/,
    );
  }
  assert.throws(() => renderQwen36Conversation([]), {
    code: ENGINE_ERROR_CODES.REJECTED,
    message: /No messages/,
  });
  assert.throws(
    () =>
      renderQwen36Conversation([
        { role: 'user', content: 'one' },
        { role: 'system', content: 'late' },
        { role: 'user', content: 'two' },
      ]),
    /beginning/,
  );
});

void test('prepareModelTokenizer downloads and verifies every pinned Qwen3.6 artifact', async (t) => {
  const { pin, vectors, artifacts } = await qwen36();
  const home = await mkdtemp(join(tmpdir(), 'gyblos-qwen36-download-'));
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
    if (url.endsWith('/chat_template.jinja'))
      return new Response(artifacts.chatTemplate);
    throw new Error('Unexpected download');
  });
  const meter = await prepareModelTokenizer(
    environment,
    MODEL_IDS.QWEN3_6_35B_A3B,
  );
  const prefix = `https://huggingface.co/${pin.repository}/resolve/${pin.revision}/`;
  assert.deepEqual(urls, [
    `${prefix}tokenizer.json`,
    `${prefix}tokenizer_config.json`,
    `${prefix}chat_template.jinja`,
  ]);
  assert.equal(
    meter.chat(vectors.cases[0]!.messages),
    vectors.cases[0]!.inputTokens,
  );
  const layout = tokenizerProfileLayout(environment, pin.meteringProfile);
  assert.equal(
    sha256(await readFile(layout.files.chatTemplate)),
    pin.chatTemplateSha256,
  );
});

void test('modelTokenizer loads the Qwen3.6 artifacts from their profile directory', async (t) => {
  const { pin, vectors, artifacts } = await qwen36();
  const home = await mkdtemp(join(tmpdir(), 'gyblos-qwen36-tokenizer-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: home };
  await writeQwen36Artifacts(environment, pin, artifacts);
  const meter = await modelTokenizer(environment, MODEL_IDS.QWEN3_6_35B_A3B);
  assert.equal(
    meter.chat(vectors.cases[0]!.messages),
    vectors.cases[0]!.inputTokens,
  );
});

void test('ensureModelTokenizer refuses a corrupt artifact when another is missing', async (t) => {
  const { pin, artifacts } = await qwen36();
  const home = await mkdtemp(join(tmpdir(), 'gyblos-qwen36-corrupt-'));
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
    ensureModelTokenizer(environment, MODEL_IDS.QWEN3_6_35B_A3B),
    {
      code: NODE_ERROR_CODES.TOKENIZER_ARTIFACT_INVALID,
      message: /hash mismatch/,
    },
  );
  assert.equal(fetched.mock.callCount(), 0);
  assert.equal(await readFile(layout.files.config, 'utf8'), 'corrupt');
});

void test('an openai seller offer loads the Qwen3.6 tokenizer for Qwen3.6', async (t) => {
  const { pin, vectors, artifacts } = await qwen36();
  const home = await mkdtemp(join(tmpdir(), 'gyblos-qwen36-seller-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: home };
  await writeQwen36Artifacts(environment, pin, artifacts);
  const settings = {
    offer: {
      modelId: MODEL_IDS.QWEN3_6_35B_A3B,
      reasoning: [REASONING_LEVELS.OFF],
      kind: OFFER_PRICING_KINDS.PAID,
      prices: { inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' },
    },
    engine: {
      index: 0,
      model: {
        kind: MODEL_CLASSIFICATIONS.CATALOG,
        id: MODEL_IDS.QWEN3_6_35B_A3B,
        requested: MODEL_IDS.QWEN3_6_35B_A3B,
      },
      engine: {
        kind: ENGINE_KINDS.OPENAI,
        url: 'http://127.0.0.1:1234/v1',
        contextTokens: 262_144,
      },
      reasoning: [REASONING_LEVELS.OFF],
    },
  } as const;
  const prepared = createSellerEngine(settings.engine, {
    fetch: globalThis.fetch,
    environment,
  });
  if (prepared.metering.mode !== CONTROL_METERING_MODES.RECOUNTED)
    assert.fail('Qwen3.6 was not recounted');
  const meter = await prepared.metering.tokenizer();
  assert.equal(
    meter.chat(vectors.cases[0]!.messages),
    vectors.cases[0]!.inputTokens,
  );
  const live = await liveSellerOffer(
    {
      settings,
      prepared,
      model: { name: 'synthetic-qwen36', contextTokens: 262_144 },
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
