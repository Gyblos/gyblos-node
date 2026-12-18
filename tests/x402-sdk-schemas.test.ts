// Guards the runtime SDK schema contract across security dependency updates.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { parsePaymentPayload } from '@x402/core/schemas';
import { BATCH_SETTLEMENT_SCHEME } from '@x402/svm';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';

function packageDirectory(specifier: string, requireModule: NodeRequire) {
  let directory = dirname(requireModule.resolve(specifier));
  while (!existsSync(join(directory, 'package.json'))) {
    const parent = dirname(directory);
    assert.notEqual(parent, directory);
    directory = parent;
  }
  return directory;
}

function packageVersion(specifier: string, requireModule: NodeRequire) {
  const directory = packageDirectory(specifier, requireModule);
  const manifest: unknown = JSON.parse(
    readFileSync(join(directory, 'package.json'), 'utf8'),
  );
  if (typeof manifest !== 'object' || manifest === null)
    assert.fail('package manifest must be an object');
  if (!('version' in manifest) || typeof manifest.version !== 'string')
    assert.fail('package manifest must carry a version');
  return manifest.version;
}

void test('x402 SDK parses nonempty authorization and extension records', () => {
  const value = {
    x402Version: 2,
    accepted: {
      scheme: BATCH_SETTLEMENT_SCHEME,
      network: DEVNET,
      amount: '1',
      asset: DEVNET_USDC,
      payTo: 'synthetic-recipient',
      maxTimeoutSeconds: 1,
      extra: { feePayer: 'synthetic-fee-payer' },
    },
    payload: { transaction: 'synthetic-unsigned-transaction' },
    extensions: { synthetic: { enabled: true } },
  };
  const parsed = parsePaymentPayload(value);
  assert.equal(parsed.success, true);
  if (parsed.success) assert.deepEqual(parsed.data, value);
  assert.equal(parsePaymentPayload({ ...value, payload: null }).success, false);
});

void test('the offline payment contract resolves the pinned x402 versions', () => {
  const rootRequire = createRequire(import.meta.url);
  const svmDirectory = packageDirectory('@x402/svm', rootRequire);
  const svmRequire = createRequire(join(svmDirectory, 'package.json'));
  assert.equal(packageVersion('@x402/svm', rootRequire), '2.34.0');
  assert.equal(packageVersion('@x402/core', svmRequire), '2.34.0');
  assert.equal(packageVersion('@x402/core', rootRequire), '2.34.0');
});
