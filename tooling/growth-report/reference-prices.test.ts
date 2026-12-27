import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { GrowthReportError } from './errors';
import {
  outputAtomicOf,
  parseReferencePrices,
  readReferencePrices,
} from './reference-prices';

const REFERENCE_FILE = fileURLToPath(
  new URL('./reference-prices.json', import.meta.url),
);

const matchedEntry = {
  modelId: 'llama-3.3-70b',
  status: 'matched',
  openRouterId: 'meta-llama/llama-3.3-70b-instruct',
  inputUsdPerMtok: '0.59',
  outputUsdPerMtok: '0.79',
  date: '2026-12-21',
  sourceUrl: 'https://openrouter.ai/meta-llama/llama-3.3-70b-instruct',
  basis: 'hugging-face-card',
};

const unmatchedEntry = {
  modelId: 'deepseek-v4.1-flash',
  status: 'no_exact_listing',
  date: '2026-12-21',
  sourceUrl: 'https://openrouter.ai/api/v1/models',
  reason: 'The listing has only a moving alias and dated snapshots.',
};

function refused(value: unknown): void {
  assert.throws(() => parseReferencePrices(value), GrowthReportError);
}

void test('a matched and an unmatched entry parse', () => {
  assert.deepEqual(
    parseReferencePrices({ entries: [matchedEntry, unmatchedEntry] }),
    [matchedEntry, unmatchedEntry],
  );
});

void test('an unknown model id is refused', () => {
  refused({ entries: [{ ...matchedEntry, modelId: 'llama3.3:70b' }] });
});

void test('an index model id outside the protocol catalog is accepted, since the index names its own ids', () => {
  assert.deepEqual(
    parseReferencePrices({
      entries: [{ ...matchedEntry, modelId: 'qwen4-35b-a3b' }],
    }),
    [{ ...matchedEntry, modelId: 'qwen4-35b-a3b' }],
  );
});

const nameMatchedEntry = {
  modelId: 'glm-5.3',
  status: 'matched',
  openRouterId: 'z-ai/glm-5.3-20260816',
  inputUsdPerMtok: '0.0774',
  outputUsdPerMtok: '1.554',
  date: '2026-12-21',
  sourceUrl: 'https://openrouter.ai/z-ai/glm-5.3',
};

void test('a matched entry records its basis, a name with the Hugging Face id where the repo cites no card', () => {
  assert.deepEqual(
    parseReferencePrices({
      entries: [{ ...nameMatchedEntry, basis: 'name-and-hugging-face-id' }],
    }),
    [{ ...nameMatchedEntry, basis: 'name-and-hugging-face-id' }],
  );
});

void test('a matched entry without a basis is refused', () => {
  refused({ entries: [nameMatchedEntry] });
});

void test('a matched entry with an unknown basis is refused', () => {
  refused({ entries: [{ ...nameMatchedEntry, basis: 'guessed' }] });
});

void test('a node-ID-shaped or digit-only model id is refused', () => {
  refused({
    entries: [{ ...matchedEntry, modelId: '0123456789abcdef'.repeat(4) }],
  });
  refused({ entries: [{ ...matchedEntry, modelId: '99999999999' }] });
});

void test('a source that is not https is refused', () => {
  refused({
    entries: [
      { ...matchedEntry, sourceUrl: 'http://openrouter.ai/meta-llama/x' },
    ],
  });
});

void test('a date that is not a calendar date is refused', () => {
  refused({ entries: [{ ...matchedEntry, date: '2026-2-1' }] });
  refused({ entries: [{ ...matchedEntry, date: '2026-02-30' }] });
});

void test('a price with more than six decimals is refused', () => {
  refused({
    entries: [{ ...matchedEntry, outputUsdPerMtok: '0.1234567' }],
  });
});

void test('two entries for one model are refused', () => {
  refused({ entries: [matchedEntry, { ...matchedEntry }] });
});

void test('a matched entry without a price is refused', () => {
  refused({
    entries: [
      {
        modelId: matchedEntry.modelId,
        status: matchedEntry.status,
        openRouterId: matchedEntry.openRouterId,
        inputUsdPerMtok: matchedEntry.inputUsdPerMtok,
        date: matchedEntry.date,
        sourceUrl: matchedEntry.sourceUrl,
      },
    ],
  });
});

void test('an unmatched entry that carries a price is refused, so no nearest match can slip in', () => {
  refused({
    entries: [{ ...unmatchedEntry, outputUsdPerMtok: '0.79' }],
  });
});

void test('a non-array entry list is refused', () => {
  refused({ entries: matchedEntry });
  refused(null);
});

void test('a matched entry with a zero output price is refused, so no report divides by zero', () => {
  refused({ entries: [{ ...matchedEntry, outputUsdPerMtok: '0' }] });
});

void test('an unknown top-level key next to the entries is refused', () => {
  refused({ entries: [matchedEntry], note: 'unchecked' });
});

void test('USD per 1M tokens converts to atomic units exactly', () => {
  assert.equal(outputAtomicOf('0.79'), 790_000n);
  assert.equal(outputAtomicOf('0.075'), 75_000n);
  assert.equal(outputAtomicOf('12'), 12_000_000n);
  assert.equal(outputAtomicOf('0.000001'), 1n);
});

void test('the committed reference file parses, and every entry is dated and sourced', () => {
  const entries = readReferencePrices(REFERENCE_FILE);
  assert.notEqual(entries.length, 0);
  for (const entry of entries) {
    assert.match(entry.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(entry.sourceUrl, /^https:\/\/openrouter\.ai\//);
  }
});
