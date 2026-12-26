import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { getBase58Decoder } from '@solana/kit';

import { openMerchantJournal } from '@gyblos/gateway/merchant-journal';
import { ENGINE_DONE_REASONS, P2P_ROLES } from '@gyblos/protocol/constants';

export const hex = () => randomBytes(32).toString('hex');
export function line() {
  return { requestId: randomUUID(), requestDigest: hex(), maxAtomic: '125' };
}
export function manifest(size = 2, baseAtomic = '8') {
  return {
    channelId: getBase58Decoder().decode(randomBytes(32)),
    baseAtomic,
    lines: Array.from({ length: size }, line).sort((a, b) =>
      a.requestId.localeCompare(b.requestId),
    ),
  };
}
export function result(requestId: string, chargedAtomic = '15') {
  return {
    requestId,
    input: 2,
    output: 7,
    chargedAtomic,
    model: 'fake-model',
    finishReason: ENGINE_DONE_REASONS.STOP,
  };
}
export function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'gyblos-merchant-journal-'));
  const path = join(root, 'batches.sqlite');
  const settings = {
    path,
    buyerNodeId: hex(),
    sellerNodeId: hex(),
    role: P2P_ROLES.BUYER,
  };
  const opened: ReturnType<typeof openMerchantJournal>[] = [];
  t.after(() => {
    for (const journal of opened) journal.close();
    rmSync(root, { recursive: true, force: true });
  });
  function open() {
    const db = openMerchantJournal(settings);
    opened.push(db);
    return db;
  }
  return { root, settings, open };
}
