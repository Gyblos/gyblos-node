import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchPoolChannelPaths,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  inspectBatchPool,
  type BatchPoolOptions,
} from '@gyblos/payments-upto/batch-session';
import {
  ensurePrivatePaymentPaths,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { multisellerLoopback } from './multiseller-session';

interface CatalogRow {
  terms: { sellerNodeId: string; expiresAt: number };
  legacy: boolean;
  ready: boolean;
  requestId: string | null;
  uncertain: boolean;
  refundedAtomic: string;
  priorSpentAtomic?: string;
}
interface Catalog {
  version: number;
  entries: CatalogRow[];
}

export const slotId = (index: number) =>
  (index + 1).toString(16).padStart(64, 'a');

export async function readCatalog(paths: BatchPoolPaths): Promise<Catalog> {
  return JSON.parse(await readFile(paths.state, 'utf8'));
}
export async function writeCatalog(paths: BatchPoolPaths, catalog: Catalog) {
  await writePrivateFile(
    paths.state,
    JSON.stringify(catalog),
    BATCH_SESSION_DEFAULTS.poolBytes,
  );
}
export async function journalHash(paths: BatchPoolPaths, nodeId: string) {
  return createHash('sha256')
    .update(await readFile(batchPoolChannelPaths(paths, nodeId).state))
    .digest('hex');
}
export async function writeJournal(
  paths: BatchPoolPaths,
  nodeId: string | null,
  journal: string,
) {
  const child =
    nodeId === null ? paths.legacy : batchPoolChannelPaths(paths, nodeId);
  await ensurePrivatePaymentPaths(child);
  await writePrivateFile(
    child.state,
    journal,
    BATCH_SESSION_DEFAULTS.stateBytes,
  );
}

export async function closedSlots(
  t: { after(run: () => Promise<void>): void },
  total: string,
  fund?: BatchPoolOptions['fund'],
  both = false,
) {
  const f = await multisellerLoopback(total, undefined, fund);
  t.after(f.close);
  const host = createBuyerSessionPool(f.options);
  for (const offer of both ? f.offers : [f.offers[0]!])
    await host.execute(
      await offer.quote(1),
      offer.input,
      AbortSignal.timeout(10_000),
    );
  await f.a.seller().close();
  await host.reconcile(AbortSignal.timeout(10_000));
  await host.close();
  const id = f.a.terms.sellerNodeId;
  const closed = (await inspectBatchPool(f.paths)).find(
    (row) => row.terms.sellerNodeId === id,
  );
  const journal = await readFile(
    batchPoolChannelPaths(f.paths, id).state,
    'utf8',
  );
  const fill = async (count: number, change: Partial<CatalogRow> = {}) => {
    const catalog = await readCatalog(f.paths);
    const template = catalog.entries.find(
      (row) => row.terms.sellerNodeId === id,
    )!;
    const ids: string[] = [];
    for (let index = 0; index < count; index++) {
      const nodeId = slotId(index);
      ids.push(nodeId);
      await writeJournal(f.paths, nodeId, journal.replaceAll(id, nodeId));
      catalog.entries.push({
        ...template,
        ...change,
        terms: { ...template.terms, sellerNodeId: nodeId },
      });
    }
    await writeCatalog(f.paths, catalog);
    return ids;
  };
  return { f, closed: closed!, journal, fill };
}
