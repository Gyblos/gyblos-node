import assert from 'node:assert/strict';
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  readControlCuts,
  writeControlCuts,
} from './support/cli-e2e-control-cuts';
import { CONTROL_CUTS } from './support/control-cut-endpoint';

void test('a seller that has the cuts file open while the test replaces it still reads it whole', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gyblos-control-cuts-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'cuts.json');
  writeControlCuts(path, [CONTROL_CUTS.OPENED]);
  const opened = openSync(path, 'r');
  t.after(() => closeSync(opened));
  writeControlCuts(path, [CONTROL_CUTS.ANSWERING, CONTROL_CUTS.HALFWAY]);
  assert.deepEqual(JSON.parse(readFileSync(opened, 'utf8')), [
    CONTROL_CUTS.OPENED,
  ]);
  assert.deepEqual(readControlCuts(path), [
    CONTROL_CUTS.ANSWERING,
    CONTROL_CUTS.HALFWAY,
  ]);
});
