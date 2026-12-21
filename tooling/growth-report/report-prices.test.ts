import assert from 'node:assert/strict';
import test from 'node:test';

import { buildReport } from './metrics';
import type { ReferencePrice } from './reference-prices';
import { formatReport } from './report';
import { scenarioInputs } from './synthetic-scenario';

const references: ReferencePrice[] = [
  {
    modelId: 'llama-3.3-70b',
    status: 'matched',
    openRouterId: 'meta-llama/llama-3.3-70b-instruct',
    inputUsdPerMtok: '0.59',
    outputUsdPerMtok: '0.79',
    date: '2026-12-21',
    sourceUrl: 'https://openrouter.ai/meta-llama/llama-3.3-70b-instruct',
    basis: 'hugging-face-card',
  },
  {
    modelId: 'gemma-4-26b',
    status: 'no_exact_listing',
    date: '2026-12-21',
    sourceUrl: 'https://openrouter.ai/api/v1/models',
    reason: 'No listing with the same version.',
  },
];

function payers(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    modelId: 'gemma-4-26b',
    sellerNodeId: 'node-a',
    buyerNodeId: 'node-buyer',
    payer: `payer-${index}`,
    outputAtomic: '1000000',
    receipts: 1,
  }));
}

void test('the price section shows buyer listed prices, the reference, the difference and the buyer rule', () => {
  const text = formatReport(
    buildReport({
      ...scenarioInputs(),
      listed: [
        { modelId: 'llama-3.3-70b', nodeId: 'node-a', outputAtomic: '1000000' },
        { modelId: 'gemma-4-26b', nodeId: 'node-a', outputAtomic: '1000000' },
      ],
      paid: payers(4),
      references,
    }),
  );
  assert.match(text, /llama-3\.3-70b/);
  assert.match(text, /\$1\.00/);
  assert.match(text, /\$0\.79/);
  assert.match(text, /\+26\.5%/);
  assert.match(text, /no reference/);
  assert.match(text, /suppressed \(<5 buyers\)/);
  assert.match(text, /not measured yet/);
});

void test('a model with five paying wallets shows its paid median instead of the suppression', () => {
  const text = formatReport(
    buildReport({
      ...scenarioInputs(),
      listed: [
        { modelId: 'gemma-4-26b', nodeId: 'node-a', outputAtomic: '1000000' },
      ],
      paid: payers(5),
      references,
    }),
  );
  assert.doesNotMatch(text, /suppressed \(<5 buyers\)/);
  assert.match(text, /\$1\.00 \(5 buyers\)/);
});
