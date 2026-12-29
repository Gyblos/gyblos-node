import { MAINNET_GENESIS, MAINNET_RPC_URL } from '@gyblos/config/network';
import { REPORT_MINIMUM } from '@gyblos/gateway/reconciliation';
import { createChainRpc } from '@gyblos/metrics-collector/chain/rpc';

import { BOUNDS, ERRORS, FLAGS, PATH } from './constants';
import { auditInput } from './inputs';
import { reconcile } from './verify';

async function parse(input: AsyncIterable<unknown>): Promise<unknown> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  for await (const chunk of input) {
    if (!(chunk instanceof Uint8Array)) throw Error();
    bytes += chunk.byteLength;
    if (bytes > BOUNDS.bytes) throw Error();
    text += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}

export async function runAudit(
  args: string[],
  input: AsyncIterable<unknown>,
  now: number,
  fetcher: typeof fetch,
) {
  try {
    const online = args[0] === FLAGS.FINALIZED;
    const summary = args[1] === FLAGS.STATEMENT;
    if (args.length !== (online ? 1 + Number(summary) : 0)) throw Error();
    const body = await parse(input);
    if (summary) {
      const { channels } = auditInput(body, now);
      if (
        channels.some((entry) => entry.source === PATH.DIRECT) ||
        channels.reduce((n, row) => n + row.expected, 0) < REPORT_MINIMUM
      )
        throw Error();
    }
    const rpc = online
      ? createChainRpc(MAINNET_RPC_URL, fetcher, MAINNET_GENESIS)
      : undefined;
    const report = await reconcile(body, now, rpc);
    if (
      summary &&
      (!report.statement || report.statement.requests < REPORT_MINIMUM)
    )
      throw Error();
    return {
      code: 0,
      output: JSON.stringify(summary ? report.statement : report),
    };
  } catch (error) {
    return {
      code: 1,
      output:
        error instanceof Error && error.message === ERRORS.UNAVAILABLE
          ? ERRORS.UNAVAILABLE
          : ERRORS.REJECTED,
    };
  }
}
