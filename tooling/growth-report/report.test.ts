import assert from 'node:assert/strict';
import test from 'node:test';

import { buildReport } from './metrics';
import { formatReport } from './report';
import {
  ACCOUNT_ONE,
  ACCOUNT_THREE,
  ACCOUNT_TWO,
  ALPHA,
  BETA,
  EXCLUDED_ACCOUNT,
  GAMMA,
  PAYER_ONE,
  PAYER_TWO,
  SCENARIO_CLAIMS,
  SCENARIO_EXCLUSIONS,
  SCENARIO_LINKS,
  scenarioInputs,
  SELLER_ONE,
  SELLER_TWO,
} from './synthetic-scenario';

const IDENTIFIERS = [
  ALPHA,
  BETA,
  GAMMA,
  SELLER_ONE,
  SELLER_TWO,
  ACCOUNT_ONE,
  ACCOUNT_TWO,
  ACCOUNT_THREE,
  EXCLUDED_ACCOUNT,
  PAYER_ONE,
  PAYER_TWO,
  ...SCENARIO_LINKS.map((link) => link.node),
  ...SCENARIO_CLAIMS.map((claim) => claim.node),
  ...SCENARIO_EXCLUSIONS.nodes,
  ...SCENARIO_EXCLUSIONS.wallets,
];

void test('the printed report names every milestone against its target', () => {
  const text = formatReport(buildReport(scenarioInputs()));
  assert.match(text, /2027-W01/);
  assert.match(text, /Developers who tried Gyblos/);
  assert.match(text, /30–50/);
  assert.match(text, /Paying buyers/);
  assert.match(text, /10–15/);
  assert.match(text, /Weekly users/);
  assert.match(text, /Independent sellers/);
  assert.match(text, /2–3/);
  assert.match(text, /Measurable differentiation/);
});

void test('the printed report carries aggregates only, never an identifier', () => {
  const text = formatReport(buildReport(scenarioInputs()));
  for (const identifier of IDENTIFIERS) {
    assert.ok(!text.includes(identifier), identifier.slice(0, 12));
  }
});

void test('the printed milestones say which counts follow live links', () => {
  const text = formatReport(buildReport(scenarioInputs()));
  assert.ok(
    text.includes(
      'Account counts take completed answers only through live links; free uses count without a link.',
    ),
  );
  assert.ok(
    text.includes(
      'Node counts come from receipts. Paying wallets exclude grant nodes and nodes currently linked to a grantee.',
    ),
  );
});
