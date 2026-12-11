import {
  batchPoolChannelPaths,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  controlAddress,
  controlArray,
  controlIdentifier,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import {
  BUYER_CHANNEL_USAGE,
  BUYER_CHANNEL_USAGE_DIAGNOSTICS,
} from './constants';

export interface ChannelUsage {
  channelId: string;
  models: string[];
  closedAt: number | null;
}

function parseUsage(value: unknown): ChannelUsage {
  const row = controlObject(value, [
    'version',
    'channelId',
    'models',
    'closedAt',
  ]);
  if (row.version !== BUYER_CHANNEL_USAGE.version) throw new Error();
  const models = controlArray(row.models, BUYER_CHANNEL_USAGE.maxModels).map(
    controlIdentifier,
  );
  if (new Set(models).size !== models.length) throw new Error();
  return {
    channelId: controlAddress(row.channelId),
    models,
    closedAt: row.closedAt === null ? null : controlInteger(row.closedAt, 1),
  };
}

export async function readChannelUsage(
  paths: BatchPoolPaths,
  nodeId: string,
): Promise<ChannelUsage | null> {
  try {
    const text = await readPrivateFile(
      batchPoolChannelPaths(paths, nodeId).usage,
      BUYER_CHANNEL_USAGE.maxBytes,
    );
    return text === undefined ? null : parseUsage(JSON.parse(text));
  } catch {
    return null;
  }
}

async function writeUsage(
  paths: BatchPoolPaths,
  nodeId: string,
  usage: ChannelUsage,
) {
  await writePrivateFile(
    batchPoolChannelPaths(paths, nodeId).usage,
    JSON.stringify({ version: BUYER_CHANNEL_USAGE.version, ...usage }) + '\n',
    BUYER_CHANNEL_USAGE.maxBytes,
  );
}

async function currentUsage(
  paths: BatchPoolPaths,
  nodeId: string,
  channelId: string,
): Promise<ChannelUsage> {
  const held = await readChannelUsage(paths, nodeId);
  return held?.channelId === channelId
    ? held
    : { channelId, models: [], closedAt: null };
}

function isModelId(model: string) {
  try {
    controlIdentifier(model);
    return true;
  } catch {
    return false;
  }
}

export async function recordChannelModel(
  paths: BatchPoolPaths,
  nodeId: string,
  model: string,
) {
  const entry = (await inspectBatchPool(paths)).find(
    (item) => item.terms.sellerNodeId === nodeId,
  );
  const channelId = entry?.stored?.snapshot.channelId;
  if (!channelId || !isModelId(model)) return;
  const usage = await currentUsage(paths, nodeId, channelId);
  const models = [
    model,
    ...usage.models.filter((item) => item !== model),
  ].slice(0, BUYER_CHANNEL_USAGE.maxModels);
  await writeUsage(paths, nodeId, { ...usage, models });
}

export async function recordChannelClosed(
  paths: BatchPoolPaths,
  nodeId: string,
  channelId: string,
  at: number,
  endedAt: number = at,
) {
  const held = await readChannelUsage(paths, nodeId);
  const usage = await currentUsage(paths, nodeId, channelId);
  if (usage.closedAt !== null || !channelId) return usage;
  const seen = held?.channelId === channelId ? at : Math.min(at, endedAt);
  const closed = { ...usage, closedAt: seen };
  await writeUsage(paths, nodeId, closed);
  return closed;
}

interface UsagePool<
  Quote extends { offer: { nodeId: string } },
  Rest extends unknown[],
  Result,
> {
  execute(quote: Quote, ...rest: Rest): Promise<Result>;
  close(): Promise<void>;
}

export function withChannelUsage<
  Quote extends { offer: { nodeId: string; selection: { modelId: string } } },
  Rest extends unknown[],
  Result,
  Pool extends UsagePool<Quote, Rest, Result>,
>(
  pool: Pool,
  record: (nodeId: string, model: string) => Promise<void>,
  sink: DiagnosticSink | undefined,
): Pool {
  let queue = Promise.resolve();
  const failed = () =>
    createDiagnostics({
      component: BUYER_CHANNEL_USAGE_DIAGNOSTICS.component,
      operation: BUYER_CHANNEL_USAGE_DIAGNOSTICS.operation,
      phases: Object.values(BUYER_CHANNEL_USAGE_DIAGNOSTICS.phases),
      codes: Object.values(BUYER_CHANNEL_USAGE_DIAGNOSTICS.codes),
      sink,
    })
      .start()
      .report({
        phase: BUYER_CHANNEL_USAGE_DIAGNOSTICS.phases.WRITE,
        code: BUYER_CHANNEL_USAGE_DIAGNOSTICS.codes.WRITE_FAILED,
      });
  return {
    ...pool,
    async execute(quote: Quote, ...rest: Rest) {
      const result = await pool.execute(quote, ...rest);
      const { nodeId, selection } = quote.offer;
      queue = queue.then(() => record(nodeId, selection.modelId)).catch(failed);
      return result;
    },
    async close() {
      await pool.close();
      await queue;
    },
  };
}
