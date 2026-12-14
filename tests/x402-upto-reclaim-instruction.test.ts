import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { generateKeyPairSigner, type AccountMeta } from '@solana/kit';
import {
  reclaimInstruction,
  UPTO_CHANNEL_ACCOUNT,
  UPTO_PROGRAM,
} from 'x402-upto-metered';

interface SdkReclaim {
  buildReclaimInstruction(args: {
    channelId: string;
    rentPayer: string;
  }): { programAddress: string; accounts: readonly AccountMeta[]; data?: Iterable<number> };
  OPEN_SLOT_WINDOW: bigint;
  PAYMENT_CHANNELS_PROGRAM_ADDRESS: string;
}

// The reclaim builder is not exported by @x402/svm; its chunk is found by the export list, as the
// withdrawal test does.
async function sdk(): Promise<SdkReclaim> {
  const entry = createRequire(
    new URL('../packages/x402-upto-metered/package.json', import.meta.url),
  ).resolve('@x402/svm');
  const esm = join(dirname(dirname(entry)), 'esm');
  const names = [
    'buildReclaimInstruction',
    'OPEN_SLOT_WINDOW',
    'PAYMENT_CHANNELS_PROGRAM_ADDRESS',
  ];
  const found: Record<string, unknown> = {};
  for (const file of await readdir(esm)) {
    if (!file.endsWith('.mjs')) continue;
    const text = await readFile(join(esm, file), 'utf8');
    const wanted = names.filter((name) =>
      new RegExp(`export \\{[^}]*\\b${name}\\b`).test(text),
    );
    if (!wanted.length) continue;
    const loaded = (await import(
      pathToFileURL(join(esm, file)).href
    )) as Record<string, unknown>;
    for (const name of wanted) found[name] ??= loaded[name];
  }
  for (const name of names)
    assert.ok(found[name] !== undefined, `SDK export ${name}`);
  return found as unknown as SdkReclaim;
}

const view = (built: {
  programAddress: unknown;
  accounts: readonly AccountMeta[];
  data?: Iterable<number>;
}) => ({
  program: String(built.programAddress),
  accounts: built.accounts.map(({ address: key, role }) => [String(key), role]),
  data: [...(built.data ?? [])],
});

void test('the reclaim instruction matches the SDK builder byte for byte', async () => {
  const builders = await sdk();
  const channelId = (await generateKeyPairSigner()).address;
  const rentPayer = (await generateKeyPairSigner()).address;
  assert.deepEqual(
    view(reclaimInstruction(channelId, rentPayer)),
    view(builders.buildReclaimInstruction({ channelId, rentPayer })),
  );
});

void test('the reclaim discriminator and open-slot window are the SDK values', async () => {
  const builders = await sdk();
  assert.equal(UPTO_PROGRAM.discriminators.RECLAIM, 9);
  assert.equal(UPTO_CHANNEL_ACCOUNT.openSlotWindow, Number(builders.OPEN_SLOT_WINDOW));
  assert.equal(UPTO_PROGRAM.id, builders.PAYMENT_CHANNELS_PROGRAM_ADDRESS);
});
