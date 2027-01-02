import assert from 'node:assert/strict';
import { mkdtempDisposable, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import { cliReaders } from '../support/channel-reader-cli';
import {
  candidate,
  createPool,
  releasedPoolWriter,
} from '../support/channel-release-pool';

let released: typeof candidate;
let compare: Awaited<ReturnType<typeof cliReaders>>;
before(async () => {
  compare = await cliReaders();
  released = await releasedPoolWriter();
});

for (const writer of ['beta21', 'candidate'] as const)
  for (const uncertain of [false, true])
    void test(
      'CLI readers preserve ' +
        writer +
        ' session/6 ' +
        (uncertain ? 'uncertain' : 'open') +
        ' channels',
      async () => {
        await using area = await mkdtempDisposable(
          join(tmpdir(), 'gyb-cli-reader-'),
        );
        const original = await realpath(area.path);
        const expected = await createPool(
          writer === 'beta21' ? released : candidate,
          original,
          uncertain,
        );
        assert.equal(
          expected.data.channels[0]!.returnsAtomic,
          uncertain ? null : '9920',
        );
        const old = await compare(original);
        assert.ok(
          isDeepStrictEqual(old, expected),
          'Official beta 21 listing mismatch',
        );
      },
    );
