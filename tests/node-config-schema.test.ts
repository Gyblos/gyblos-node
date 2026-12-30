// Keeps the published config.toml JSON Schema in step with the validator: both accept every example and
// valid fixture, both reject every invalid fixture except the documented cross-field rules.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  NODE_CONFIG_LIMITS,
  NODE_CONFIG_VERSION,
  OFFER_CURRENCIES,
} from '@gyblos/node/constants';
import { parseNodeConfig, parseTomlDocument } from '@gyblos/node/node-config';
import { MODEL_CATALOG } from '@gyblos/protocol';
import {
  ENGINE_KINDS,
  REASONING_LEVELS,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';

import { createValidator } from './support/json-schema';
import {
  BASE,
  exampleFiles,
  offer,
  SCHEMA_PATH,
  VALID_FIXTURES,
} from './support/node-config-fixtures';
import { INVALID_FIXTURES } from './support/node-config-invalid';

const schema: unknown = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));

function schemaObject() {
  assert.ok(schema !== null && typeof schema === 'object');
  return schema as Record<string, unknown>;
}

const validate = createValidator(schemaObject());

function parse(toml: string) {
  const document = parseTomlDocument(toml);
  assert.ok(document.ok);
  return document.document;
}

function definition(name: string) {
  const definitions = schemaObject().definitions as Record<
    string,
    Record<string, unknown>
  >;
  const found = definitions[name];
  assert.ok(found, name);
  return found;
}

function property(owner: Record<string, unknown>, name: string) {
  return (owner.properties as Record<string, Record<string, unknown>>)[name];
}

void test('the schema accepts every example and valid fixture', () => {
  for (const sample of [...exampleFiles(), ...VALID_FIXTURES])
    assert.equal(validate(parse(sample.toml)), true, sample.name);
});

void test('the schema rejects every invalid fixture the validator rejects, except cross-field rules', () => {
  for (const fixture of INVALID_FIXTURES) {
    if (fixture.code === 'TOML_SYNTAX') continue;
    assert.equal(parseNodeConfig(fixture.toml).ok, false, fixture.name);
    assert.equal(
      validate(parse(fixture.toml)),
      fixture.schemaAccepts === true,
      fixture.name,
    );
  }
});

void test('schema vocabularies come from the canonical catalogs', () => {
  const root = schemaObject();
  assert.deepEqual(property(root, 'version'), {
    description: property(root, 'version')?.description,
    type: 'integer',
    const: NODE_CONFIG_VERSION,
  });
  const catalogNames = MODEL_CATALOG.flatMap((model) => [
    model.id,
    ...model.aliases,
  ]);
  assert.deepEqual(definition('catalogModel').enum, catalogNames);
  assert.deepEqual(property(definition('offer'), 'reasoning')?.items, {
    enum: Object.values(REASONING_LEVELS),
  });
  assert.deepEqual(property(definition('offer'), 'options')?.items, {
    enum: Object.values(REQUEST_OPTIONS),
  });
  assert.deepEqual(
    property(definition('engine'), 'kind')?.enum,
    Object.values(ENGINE_KINDS),
  );
  assert.deepEqual(
    property(definition('price'), 'currency')?.enum,
    Object.values(OFFER_CURRENCIES),
  );
  assert.equal(
    property(root, 'offers')?.maxItems,
    NODE_CONFIG_LIMITS.maxOffers,
  );
  assert.equal(
    property(definition('free'), 'daily_token_cap')?.maximum,
    NODE_CONFIG_LIMITS.maxTokenCap,
  );
  const context = property(definition('engine'), 'context_tokens');
  assert.equal(context?.minimum, NODE_CONFIG_LIMITS.minContextTokens);
  assert.equal(context?.maximum, NODE_CONFIG_LIMITS.maxContextTokens);
});

void test('the schema decimal pattern and the validator agree on every price spelling', () => {
  const spellings = [
    '0',
    '0.1',
    '0.10',
    '1.50',
    '2.0',
    '0.000001',
    '0.0000010',
    '9999.999999',
    '9999.9999990',
    '0.0000001',
    '10000',
    '00.1',
    '01',
    '1.',
    '.5',
    '+1',
    '-1',
    '1e3',
    '1.5.0',
    ' 1',
    '',
  ];
  for (const spelling of spellings) {
    const cached =
      BASE +
      offer({
        pricing: `price = { input_per_mtok = "9999.999999", cached_input_per_mtok = "${spelling}", output_per_mtok = "1", currency = "USDC" }`,
      });
    assert.equal(
      validate(parse(cached)),
      parseNodeConfig(cached).ok,
      JSON.stringify(spelling),
    );
    const toml =
      BASE +
      offer({
        pricing: `price = { input_per_mtok = "${spelling}", output_per_mtok = "1", currency = "USDC" }`,
      });
    assert.equal(
      validate(parse(toml)),
      parseNodeConfig(toml).ok,
      JSON.stringify(spelling),
    );
  }
});

void test('diagnostic editor schema and runtime validator accept the same independent controls', async () => {
  const { DIAGNOSTIC_LEVELS } = await import('@gyblos/runtime/constants');
  assert.deepEqual(
    property(definition('diagnostics'), 'level')?.enum,
    Object.values(DIAGNOSTIC_LEVELS),
  );
  for (const level of [...Object.values(DIAGNOSTIC_LEVELS), 'SECRET-CANARY']) {
    for (const enabled of ['true', 'false', '"invalid"']) {
      const toml =
        BASE + `\n[diagnostics]\nenabled = ${enabled}\nlevel = "${level}"\n`;
      assert.equal(validate(parse(toml)), parseNodeConfig(toml).ok);
    }
  }
});

void test('free.promo_required is a boolean in schema and validator and reaches the parsed offer', () => {
  const freeOffer = (flag: string) =>
    BASE +
    '[[offers]]\nmodel = "qwen3:0.6b"\nreasoning = ["off"]\n' +
    'engine = { kind = "ollama", url = "http://127.0.0.1:11434" }\n' +
    `free = { daily_token_cap = 200000, per_buyer_cap = 5000${flag} }\n`;
  for (const value of ['true', 'false', '"yes"', '1']) {
    const toml = freeOffer(`, promo_required = ${value}`);
    assert.equal(validate(parse(toml)), parseNodeConfig(toml).ok, value);
  }
  const parsed = parseNodeConfig(freeOffer(', promo_required = true'));
  assert.equal(parsed.ok, true);
  assert.equal(
    parsed.ok && parsed.config.offers[0]?.pricing.kind === 'free'
      ? parsed.config.offers[0].pricing.promoRequired
      : undefined,
    true,
  );
  const defaulted = parseNodeConfig(freeOffer(''));
  assert.equal(
    defaulted.ok && defaulted.config.offers[0]?.pricing.kind === 'free'
      ? defaulted.config.offers[0].pricing.promoRequired
      : 'missing',
    undefined,
  );
});

void test('the seller schema describes optional hosted caching and private model costs', () => {
  const costs = 'input_per_mtok = "1", output_per_mtok = "2"';
  const valid = (kind: string, extra: string, free = false) =>
    validate(
      parse(
        BASE +
          offer({
            engine: `{ kind = "${kind}", url = "https://example.com/v1", context_tokens = 8192, prompt_cache = true }`,
            ...(free && {
              pricing:
                'free = { daily_token_cap = 20000, per_buyer_cap = 1000 }',
            }),
            extra: `cost = { ${costs}${extra} }`,
          }),
      ),
    );
  assert.equal(valid('openai', ', target_margin_bps = 0'), true);
  assert.equal(
    valid(
      'anthropic',
      ', cache_write_per_mtok = "1.25", cached_input_per_mtok = "0.1"',
    ),
    true,
  );
  assert.equal(valid('anthropic', ''), false);
  assert.equal(valid('openai', ', target_margin_bps = 10000'), false);
  assert.equal(valid('openai', ', target_margin_bps = 3', true), false);
  assert.equal(valid('openai', '', true), true);
  assert.equal(valid('ollama', ''), false);
  for (const kind of ['openai', 'anthropic', 'ollama']) {
    const row = parse(
      BASE +
        offer({
          engine: `{ kind="${kind}", url="https://example.com", context_tokens=4096, stream_options=false }`,
        }),
    );
    assert.equal(validate(row), kind === 'openai');
  }
});
