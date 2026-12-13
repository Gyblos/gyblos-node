import assert from 'node:assert/strict';
import test from 'node:test';

import { parseNodeConfig } from '@gyblos/node/node-config';

const BASE = `version = 1

[node]
network = "devnet"

[[offers]]
model = "qwen3-0.6b"
engine = { kind = "ollama", url = "http://127.0.0.1:11434/" }
reasoning = ["off"]
free = { daily_token_cap = 200000, per_buyer_cap = 20000 }
`;

function limits(value: string) {
  return parseNodeConfig(
    `${BASE}\n[limits]\nmax_free_buyers_per_day = ${value}\n`,
  );
}

void test('the documented buyer ceiling is accepted and one above it is refused', () => {
  const accepted = limits('65536');
  assert.equal(
    accepted.ok,
    true,
    JSON.stringify(!accepted.ok && accepted.issues),
  );
  assert.equal(limits('65537').ok, false);
});
