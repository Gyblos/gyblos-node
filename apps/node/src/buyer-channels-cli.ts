import { parseArgs } from 'node:util';

import {
  listBuyerChannels,
  type BuyerChannelRow,
} from '@gyblos/node/buyer-channels';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import { SESSION_REFUND_TEXT } from '@gyblos/protocol/payment-session';

import { closeMain, type CloseDeps } from './buyer-channel-close-cli';
import { missingBuyer, UNREADABLE_RECORDS } from './buyer-home-state';
import { CLI_FAILURE_CODES } from './cli-constants';
import { CHANNEL_LIST_ERRORS } from './cli-failure';
import { jsonFailure, jsonRequested, jsonSuccess } from './cli-json';
import { BUYER_CHANNELS_COMMANDS, EXIT, ID_PREFIX_CHARS } from './constants';

const USAGE = `Usage: gyblos buyer channels [--json]\n       gyblos buyer channels ${BUYER_CHANNELS_COMMANDS.CLOSE} <seller id prefix> [--yes] [--json]\n`;

export function channelListText(rows: readonly BuyerChannelRow[]): string {
  if (rows.length === 0) return 'No payment channels.\n';
  const lines = [
    'nodeId    owner     state  used/deposit USDC  ends at  returns USDC',
  ];
  for (const row of rows) {
    const used = atomicToUsdc(BigInt(row.usedAtomic));
    const deposit = atomicToUsdc(BigInt(row.depositAtomic));
    const missing =
      row.state !== BUYER_CHANNEL_STATES.CLOSED
        ? 'unknown'
        : row.refundLost
          ? SESSION_REFUND_TEXT.LOST
          : SESSION_REFUND_TEXT.NOT_SHOWN;
    const returns =
      row.returnsAtomic === null
        ? missing
        : atomicToUsdc(BigInt(row.returnsAtomic));
    lines.push(
      `${row.sellerNodeId.slice(0, ID_PREFIX_CHARS)}  ${row.seller.slice(0, ID_PREFIX_CHARS)}  ${row.state}${row.legacy ? ' (legacy)' : ''}  ${used}/${deposit}  ${new Date(row.expiresAt).toISOString()}  ${returns}`,
    );
  }
  return lines.join('\n') + '\n';
}

export async function main(
  argv: readonly string[] = [],
  deps: CloseDeps = {},
): Promise<number | undefined> {
  if (argv[0] === BUYER_CHANNELS_COMMANDS.CLOSE)
    return closeMain(argv.slice(1), deps);
  const out = deps.out ?? ((text: string) => process.stdout.write(text));
  const err = deps.err ?? ((text: string) => process.stderr.write(text));
  const output = { stdout: out };
  let json: boolean;
  try {
    json =
      parseArgs({
        args: [...argv],
        options: { json: { type: 'boolean', default: false } },
        allowPositionals: false,
      }).values.json === true;
  } catch {
    if (jsonRequested(argv))
      return jsonFailure(
        output,
        CLI_FAILURE_CODES.USAGE,
        'the command line was not understood',
        EXIT.failure,
        { code: CHANNEL_LIST_ERRORS.USAGE, usage: USAGE },
      );
    err(USAGE);
    return 1;
  }
  const environment = deps.environment ?? process.env;
  let rows: BuyerChannelRow[];
  try {
    rows = await listBuyerChannels(environment, (deps.now ?? Date.now)());
  } catch {
    if (json)
      return jsonFailure(
        output,
        CLI_FAILURE_CODES.PRIVATE_FILE_UNREADABLE,
        UNREADABLE_RECORDS,
        EXIT.failure,
        { code: CHANNEL_LIST_ERRORS.UNREADABLE },
      );
    err(UNREADABLE_RECORDS + '\n');
    return 1;
  }
  const missing = rows.length ? undefined : await missingBuyer(environment);
  if (missing && json)
    return jsonFailure(output, missing.entry, missing.cause, EXIT.failure, {
      code: CHANNEL_LIST_ERRORS.MISSING,
    });
  if (missing) {
    err(missing.cause + '\n');
    return EXIT.failure;
  }
  if (json) return jsonSuccess(output, { channels: rows });
  out(channelListText(rows));
  return undefined;
}
