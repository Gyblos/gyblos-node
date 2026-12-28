import assert from 'node:assert/strict';
import test from 'node:test';

import { tokenizerProfileLayout } from '@gyblos/config';
import { CONFIG_PATH_ERROR } from '@gyblos/config/constants';
import { MODEL } from '@gyblos/engine-ollama/constants';
import {
  MODEL_CLASSIFICATIONS,
  MODEL_IDS,
  PROTOCOL_ERROR_CODES,
  TOKENIZER_ARTIFACT_LAYOUTS,
  TOKENIZER_PROFILES,
} from '@gyblos/protocol/constants';
import {
  MODEL_CATALOG,
  pinnedTokenizerUsesChatTemplate,
  resolveModel,
  tokenizerProfileSpec,
  usesCertifiedOutputPrefixes,
  usesPinnedTokenizer,
} from '@gyblos/protocol/models';

const QWEN3 = [
  MODEL_IDS.QWEN3_0_6B,
  MODEL_IDS.QWEN3_1_7B,
  MODEL_IDS.QWEN3_4B,
  MODEL_IDS.QWEN3_8B,
  MODEL_IDS.QWEN3_14B,
  MODEL_IDS.QWEN3_32B,
  MODEL_IDS.QWEN3_30B_A3B,
  MODEL_IDS.QWEN3_235B_A22B,
];

void test('every Qwen3 hybrid model pins the recount tokenizer and is recountable', () => {
  for (const id of QWEN3) {
    const entry = MODEL_CATALOG.find((model) => model.id === id);
    assert.ok(entry?.tokenizer, id);
    assert.equal(entry.tokenizer.sha256, MODEL.tokenizerSha256, id);
    assert.equal(entry.tokenizer.configSha256, MODEL.configSha256, id);
    assert.equal(entry.tokenizer.chatTemplateSha256, null, id);
    assert.equal(entry.tokenizer.meteringProfile, TOKENIZER_PROFILES.QWEN3, id);
    assert.match(entry.tokenizer.repository, /^Qwen\/Qwen3-/, id);
    assert.match(entry.tokenizer.revision, /^[0-9a-f]{40}$/, id);
    assert.equal(usesPinnedTokenizer(id), true, id);
    assert.equal(usesCertifiedOutputPrefixes(id), true, id);
  }
});

void test('Ollama tags resolve to the catalog models', () => {
  for (const [tag, id] of [
    ['qwen3:1.7b', MODEL_IDS.QWEN3_1_7B],
    ['qwen3:8b', MODEL_IDS.QWEN3_8B],
    ['qwen3:14b', MODEL_IDS.QWEN3_14B],
    ['qwen3:32b', MODEL_IDS.QWEN3_32B],
  ] as const) {
    const resolved = resolveModel(tag);
    assert.equal(resolved.kind, MODEL_CLASSIFICATIONS.CATALOG, tag);
    assert.equal(
      resolved.kind === MODEL_CLASSIFICATIONS.CATALOG && resolved.model.id,
      id,
    );
  }
});

void test('Qwen3.6 pins its own tokenizer profile and is recountable', () => {
  const entry = MODEL_CATALOG.find(
    (model) => model.id === MODEL_IDS.QWEN3_6_35B_A3B,
  );
  assert.ok(entry?.tokenizer);
  assert.equal(entry.tokenizer.meteringProfile, TOKENIZER_PROFILES.QWEN3_6);
  assert.match(entry.tokenizer.chatTemplateSha256 ?? '', /^[0-9a-f]{64}$/);
  assert.equal(usesPinnedTokenizer(MODEL_IDS.QWEN3_6_35B_A3B), true);
  assert.equal(usesCertifiedOutputPrefixes(MODEL_IDS.QWEN3_6_35B_A3B), false);
});

void test('DeepSeek V4.1 Flash pins its own tokenizer profile and is recountable', () => {
  const entry = MODEL_CATALOG.find(
    (model) => model.id === MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  );
  assert.ok(entry?.tokenizer);
  assert.equal(
    entry.tokenizer.repository,
    'deepseek-ai/DeepSeek-V4.1-Flash-1214',
  );
  assert.equal(
    entry.tokenizer.revision,
    '1589ebaad349c28fa53ee02584ff0b48c1728522',
  );
  assert.equal(
    entry.tokenizer.meteringProfile,
    TOKENIZER_PROFILES.DEEPSEEK_V41,
  );
  assert.equal(entry.tokenizer.chatTemplateSha256, null);
  assert.equal(usesPinnedTokenizer(MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214), true);
  assert.equal(
    usesCertifiedOutputPrefixes(MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214),
    false,
  );
});

void test('models sharing a metering profile pin exactly the same artifacts', () => {
  const profiles = new Map<string, string>();
  for (const model of MODEL_CATALOG) {
    if (!model.tokenizer) continue;
    const artifacts = [
      model.tokenizer.sha256,
      model.tokenizer.configSha256,
      model.tokenizer.chatTemplateSha256,
    ].join(':');
    const key = model.tokenizer.meteringProfile;
    assert.equal(profiles.get(key) ?? artifacts, artifacts, model.id);
    assert.equal(
      model.tokenizer.chatTemplateSha256 !== null,
      tokenizerProfileSpec(key).artifacts.chatTemplate,
      model.id,
    );
    profiles.set(key, artifacts);
  }
});

void test('metering profiles specify artifact layout and output capabilities', () => {
  const qwen3Spec = tokenizerProfileSpec(TOKENIZER_PROFILES.QWEN3);
  assert.equal(qwen3Spec.renderer, TOKENIZER_PROFILES.QWEN3);
  assert.equal(
    qwen3Spec.artifacts.layout,
    TOKENIZER_ARTIFACT_LAYOUTS.LEGACY_SHARED,
  );
  assert.equal(qwen3Spec.artifacts.chatTemplate, false);
  assert.deepEqual(qwen3Spec.output, {
    certifiedPrefix: true,
    streamCounter: true,
  });

  const qwen36Spec = tokenizerProfileSpec(TOKENIZER_PROFILES.QWEN3_6);
  assert.equal(qwen36Spec.renderer, TOKENIZER_PROFILES.QWEN3_6);
  assert.equal(qwen36Spec.artifacts.layout, TOKENIZER_ARTIFACT_LAYOUTS.PROFILE);
  assert.equal(qwen36Spec.artifacts.chatTemplate, true);
  assert.deepEqual(qwen36Spec.output, {
    certifiedPrefix: false,
    streamCounter: true,
  });
});

void test('tokenizer profile mismatches and unsafe directory names have typed codes', () => {
  const entry = MODEL_CATALOG.find(
    (model) => model.id === MODEL_IDS.QWEN3_6_35B_A3B,
  );
  const pin = entry?.tokenizer;
  assert.ok(pin);
  assert.throws(
    () =>
      pinnedTokenizerUsesChatTemplate({
        ...pin,
        chatTemplateSha256: null,
      }),
    { code: PROTOCOL_ERROR_CODES.INVALID_TOKENIZER_PROFILE },
  );
  assert.throws(() => tokenizerProfileLayout({}, '../private'), {
    code: CONFIG_PATH_ERROR.INVALID_TOKENIZER_PROFILE,
  });
});

void test('the DeepSeek V4.1 profile has no certified prefixes and has a stream counter', () => {
  const deepseekSpec = tokenizerProfileSpec(TOKENIZER_PROFILES.DEEPSEEK_V41);
  assert.equal(deepseekSpec.renderer, TOKENIZER_PROFILES.DEEPSEEK_V41);
  assert.equal(
    deepseekSpec.artifacts.layout,
    TOKENIZER_ARTIFACT_LAYOUTS.PROFILE,
  );
  assert.equal(deepseekSpec.artifacts.chatTemplate, false);
  assert.deepEqual(deepseekSpec.output, {
    certifiedPrefix: false,
    streamCounter: true,
  });
});

void test('Qwen4 pins its own tokenizer profile and is recountable', () => {
  const entry = MODEL_CATALOG.find(
    (model) => model.id === MODEL_IDS.QWEN4_35B_A3B,
  );
  assert.ok(entry?.tokenizer);
  assert.equal(entry.tokenizer.meteringProfile, TOKENIZER_PROFILES.QWEN4);
  assert.equal(entry.tokenizer.artifactDirectory, 'tokenizer-compat');
  assert.match(entry.tokenizer.chatTemplateSha256 ?? '', /^[0-9a-f]{64}$/);
  assert.equal(usesPinnedTokenizer(MODEL_IDS.QWEN4_35B_A3B), true);
  assert.equal(usesCertifiedOutputPrefixes(MODEL_IDS.QWEN4_35B_A3B), false);
  const spec = tokenizerProfileSpec(TOKENIZER_PROFILES.QWEN4);
  assert.equal(spec.renderer, TOKENIZER_PROFILES.QWEN4);
  assert.equal(spec.artifacts.layout, TOKENIZER_ARTIFACT_LAYOUTS.PROFILE);
  assert.equal(spec.artifacts.chatTemplate, true);
  assert.equal(spec.controlSegments, true);
  assert.deepEqual(spec.output, {
    certifiedPrefix: false,
    streamCounter: true,
  });
});

void test('a model without the pinned tokenizer is not recountable', () => {
  assert.equal(usesPinnedTokenizer(MODEL_IDS.GPT_OSS_20B), false);
  assert.equal(usesPinnedTokenizer('acme/chat-small'), false);
  assert.equal(usesCertifiedOutputPrefixes(MODEL_IDS.GPT_OSS_20B), false);
});
