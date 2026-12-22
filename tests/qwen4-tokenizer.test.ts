import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { zstdDecompressSync } from 'node:zlib';

import { tokenizerProfileLayout, type HomeEnvironment } from '@gyblos/config';
import { createModelTokenizer } from '@gyblos/engine-ollama';
import { renderQwen4Conversation } from '@gyblos/engine-ollama/qwen4-template';
import { prepareModelTokenizer } from '@gyblos/node/artifacts';
import { createSellerEngine } from '@gyblos/node/engine-registry';
import { liveSellerOffer } from '@gyblos/node/seller-offers';
import {
  CONTROL_METERING_MODES,
  ENGINE_KINDS,
  FREE_CHAT_ROLES,
  MODEL_CLASSIFICATIONS,
  MODEL_IDS,
  OFFER_PRICING_KINDS,
  REASONING_LEVELS,
  TOKENIZER_PROFILES,
} from '@gyblos/protocol/constants';
import { MODEL_CATALOG } from '@gyblos/protocol/models';

import { assertControlSegmentConformance } from './support/tokenizer-conformance';

const sha256 = (body: string | Buffer) =>
  createHash('sha256').update(body).digest('hex');

async function qwen4() {
  const entry = MODEL_CATALOG.find(
    (model) => model.id === MODEL_IDS.QWEN4_35B_A3B,
  );
  assert.ok(entry?.tokenizer);
  const vectors = JSON.parse(
    await readFile('tests/fixtures/qwen4-chat-template-vectors.json', 'utf8'),
  );
  const compressed = await readFile('tests/fixtures/qwen4-tokenizer.json.zst');
  return {
    pin: entry.tokenizer,
    vectors,
    artifacts: {
      tokenizer: zstdDecompressSync(compressed).toString('utf8'),
      config: await readFile(
        'tests/fixtures/qwen4-tokenizer-config.json',
        'utf8',
      ),
      chatTemplate: await readFile(
        'tests/fixtures/qwen4-chat-template.jinja',
        'utf8',
      ),
    },
  };
}

async function writeQwen4Artifacts(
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

void test('Qwen4 pins its revision, artifact directory and fixed-effort text profile', async () => {
  const { pin, vectors, artifacts } = await qwen4();
  assert.equal(pin.repository, 'Qwen/Qwen4-35B-A3B');
  assert.equal(pin.revision, 'c93e56b88723044caa5fb44d752795e41f7a0cc8');
  assert.equal(pin.artifactDirectory, 'tokenizer-compat');
  assert.equal(pin.meteringProfile, TOKENIZER_PROFILES.QWEN4_TEXT_OFF);
  assert.equal(pin.sha256, sha256(artifacts.tokenizer));
  assert.equal(pin.configSha256, sha256(artifacts.config));
  assert.equal(pin.chatTemplateSha256, sha256(artifacts.chatTemplate));
  assert.equal(vectors.artifactDirectory, pin.artifactDirectory);
  assert.equal(vectors.artifactSha256, pin.sha256);
  assert.equal(vectors.configSha256, pin.configSha256);
  assert.equal(vectors.chatTemplateSha256, pin.chatTemplateSha256);
  assert.match(vectors.referenceBpeModelSha256, /^[0-9a-f]{64}$/);
  assert.match(vectors.referenceEncoderSha256, /^[0-9a-f]{64}$/);
  assert.match(vectors.referenceImplementationSha256, /^[0-9a-f]{64}$/);
  assert.equal(
    vectors.licenseSha256,
    sha256(await readFile('tests/fixtures/Qwen4-LICENSE')),
  );
});

void test('negative Qwen4 conformance cases are explicit vector data', async () => {
  const { vectors } = await qwen4();
  const negatives = vectors.cases.filter(
    (item: { profileAccepted?: boolean }) => item.profileAccepted === false,
  );
  assert.deepEqual(
    negatives.map((item: { name: string }) => item.name),
    [
      'tool-role',
      'multimodal-content',
      'reasoning-content',
      'assistant-tool-calls',
    ],
  );
  assert.equal(
    negatives.every(
      (item: { profileError?: string }) =>
        item.profileError === 'Unsupported conversation',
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

void test('Qwen4 segment renderer matches the reference golden vectors exactly', async () => {
  const { vectors } = await qwen4();
  assert.equal(vectors.cases.length, 17);
  assertControlSegmentConformance(vectors.cases, {
    render: renderQwen4Conversation,
  });
});

void test('Qwen4 recount uses exact reference input and output token counts', async () => {
  const { pin, vectors, artifacts } = await qwen4();
  const meter = createModelTokenizer(artifacts, pin);
  assertControlSegmentConformance(vectors.cases, {
    count: (messages) => meter.chat(messages),
  });
  assert.equal(meter.input('Hello'), vectors.cases[0]!.inputTokens);
  for (const item of vectors.outputs)
    assert.equal(meter.count(item.text), item.outputTokens);
  assert.equal(meter.count('<think>'), 3);
  assert.equal(meter.count('<|im_end|>'), 6);
  assert.equal(meter.output, undefined);
  assert.equal(meter.stablePrefix, undefined);
  assert.equal(meter.streamCounter, undefined);
});

void test('Qwen4 recount accepts control-shaped text and refuses unsupported input', async () => {
  const { pin, vectors, artifacts } = await qwen4();
  const meter = createModelTokenizer(artifacts, pin);
  const controlCase = vectors.cases.find(
    (item: { name: string }) => item.name === 'control-shaped-user',
  );
  assert.equal(meter.chat(controlCase.messages), controlCase.inputTokens);
  const messages = [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }];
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
          role: FREE_CHAT_ROLES.ASSISTANT,
          content: '',
          toolCalls: [{ id: 'call', name: 'lookup', arguments: '{}' }],
        },
        messages[0]!,
      ]),
    /Unsupported/,
  );
});

void test('prepareModelTokenizer downloads Qwen4 artifacts from their pinned directory', async (t) => {
  const { pin, vectors, artifacts } = await qwen4();
  const home = await mkdtemp(join(tmpdir(), 'gyblos-qwen4-download-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: home };
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith('/tokenizer-compat/tokenizer.json'))
      return new Response(artifacts.tokenizer);
    if (url.endsWith('/tokenizer-compat/tokenizer_config.json'))
      return new Response(artifacts.config);
    if (url.endsWith('/tokenizer-compat/chat_template.jinja'))
      return new Response(artifacts.chatTemplate);
    throw new Error('Unexpected download');
  });
  const meter = await prepareModelTokenizer(
    environment,
    MODEL_IDS.QWEN4_35B_A3B,
  );
  const prefix = `https://huggingface.co/${pin.repository}/resolve/${pin.revision}/tokenizer-compat/`;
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

void test('an openai seller offer loads the Qwen4 tokenizer for Qwen4', async (t) => {
  const { pin, vectors, artifacts } = await qwen4();
  const home = await mkdtemp(join(tmpdir(), 'gyblos-qwen4-seller-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: home };
  await writeQwen4Artifacts(environment, pin, artifacts);
  const settings = {
    offer: {
      modelId: MODEL_IDS.QWEN4_35B_A3B,
      reasoning: [REASONING_LEVELS.OFF],
      kind: OFFER_PRICING_KINDS.PAID,
      prices: { inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' },
    },
    engine: {
      index: 0,
      model: {
        kind: MODEL_CLASSIFICATIONS.CATALOG,
        id: MODEL_IDS.QWEN4_35B_A3B,
        requested: MODEL_IDS.QWEN4_35B_A3B,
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
    assert.fail('Qwen4 was not recounted');
  const meter = await prepared.metering.tokenizer();
  assert.equal(
    meter.chat(vectors.cases[0]!.messages),
    vectors.cases[0]!.inputTokens,
  );
  const live = await liveSellerOffer(
    {
      settings,
      prepared,
      model: { name: 'synthetic-qwen4', contextTokens: 262_144 },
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
