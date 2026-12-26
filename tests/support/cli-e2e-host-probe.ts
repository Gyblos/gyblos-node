import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { ACCEPTANCE } from '@gyblos/lab-harness/acceptance/constants';

import { cliE2eHost } from './cli-e2e-host';

await (await cliE2eHost()).close();
await assert.rejects(cliE2eHost({}, undefined, undefined, -1), {
  code: 'ERR_OUT_OF_RANGE',
});
const remaining = (await readdir(tmpdir())).filter((name) =>
  name.startsWith(ACCEPTANCE.temporaryPrefix),
);
assert.deepEqual(remaining, []);
