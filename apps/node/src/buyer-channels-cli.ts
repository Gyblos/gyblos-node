import { parseArgs } from 'node:util';

import {
  listBuyerChannels,
  type BuyerChannelRow,
} from '@gyblos/node/buyer-channels';
import { atomicToUsdc } from '@gyblos/node/node-config-price';

import { closeMain, type CloseDeps } from './buyer-channel-close-cli';
import { BUYER_CHANNELS_COMMANDS } from './constants';

const ID_PREFIX_CHARS = 8;
const USAGE = `Usage: gyblos buyer channels [--json]\n       gyblos buyer channels ${BUYER_CHANNELS_COMMANDS.CLOSE} <seller id prefix> [--yes]\n`;

function textRows(rows: readonly BuyerChannelRow[]): string {
  if (rows.length === 0) return 'No payment channels.\n';
  const lines = [
    'nodeId    owner     state  used/deposit USDC  ends at  returns USDC',
  ];
  for (const row of rows) {
    const used = atomicToUsdc(BigInt(row.usedAtomic));
    const deposit = atomicToUsdc(BigInt(row.depositAtomic));
    const returns =
      row.returnsAtomic === null
        ? 'unknown'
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
  let json: boolean;
  try {
    json =
      parseArgs({
        args: [...argv],
        options: { json: { type: 'boolean', default: false } },
        allowPositionals: false,
      }).values.json === true;
  } catch {
    err(USAGE);
    return 1;
  }
  let rows: BuyerChannelRow[];
  try {
    rows = await listBuyerChannels(
      deps.environment ?? process.env,
      (deps.now ?? Date.now)(),
    );
  } catch {
    err('the payment channels could not be read; try again.\n');
    return 1;
  }
  out(
    json ? JSON.stringify({ channels: rows }, null, 2) + '\n' : textRows(rows),
  );
  return undefined;
}
