import assert from 'node:assert/strict';
import test from 'node:test';

import { publicationMinutes } from './support/seller-publication-minutes';

const MINUTES = 5;

for (const [name, turns, share] of [
  ['one check in six', 'x.....', 1],
  ['every other check', 'x.x.x.', 1],
  ['three checks in a row', 'xxx...', 1],
  ['four checks in six', 'xx.xx.', 0.6],
  ['every check', 'xxxxxx', 0.45],
] as const)
  void test(`a seller found busy at ${name} stays inside the index quota and is listed while it is free`, async () => {
    const { refused, free, visible } = await publicationMinutes(
      [...turns].map((turn) => turn === 'x'),
      MINUTES,
    );
    assert.deepEqual(refused, []);
    assert.ok(visible >= free * share, `${visible} of ${free} s`);
  });
