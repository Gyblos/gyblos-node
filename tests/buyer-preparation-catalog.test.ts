import assert from 'node:assert/strict';
import test from 'node:test';

import { errorDiagnostic } from '@gyblos/buyer/diagnostics';
import { preparationReason } from '@gyblos/buyer/session-prepare';
import { PRIVATE_FILE_CODES } from '@gyblos/runtime/constants';
import { PrivateFileError } from '@gyblos/runtime/private-file';

void test('prepare-channel maps a private journal failure to its own reason', () => {
  assert.equal(
    preparationReason(new PrivateFileError()),
    PRIVATE_FILE_CODES.UNAVAILABLE,
  );
});

void test('prepare-channel falls back to the generic diagnostic for other errors', () => {
  const error = new Error('PRIVATE_SENTINEL');
  assert.equal(preparationReason(error), errorDiagnostic(error));
  assert.equal(
    preparationReason('PRIVATE_SENTINEL'),
    errorDiagnostic('PRIVATE_SENTINEL'),
  );
});
