import { parseArgs } from 'node:util';

import {
  buyerBalanceReport,
  type BuyerBalanceReport,
} from '@gyblos/buyer/buyer-balance';
import { loadBuyerSelectionConfig } from '@gyblos/buyer/buyer-config-file';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import type { SolanaNetwork } from '@gyblos/config/network';
import {
  listBuyerChannels,
  type BuyerChannelRow,
} from '@gyblos/node/buyer-channels';
import { buyerUsdcBalance } from '@gyblos/node/buyer-funding';
import { readBuyerKeyFile } from '@gyblos/node/buyer-payer';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import { loadRole, roleNetwork } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import {
  capitalizedFirst,
  missingMaxSpend,
  missingPriceLimits,
} from './buyer-init-text';
import { copyToClipboard } from './cli-clipboard';
import { CLI_FAILURE_CODES, type CliFailureEntry } from './cli-constants';
import { jsonFailure, jsonRequested, jsonSuccess } from './cli-json';
import { createUx, type Ux } from './cli-ux';
import { EXIT } from './constants';

const USAGE = 'Usage: gyblos buyer quickstart [--json]';
const NO_SETUP = 'No buyer setup found. Run `gyblos buyer init` first.';
const NO_WALLET = 'No wallet found. Run `gyblos buyer init` first.';
const NO_MONEY = 'Your wallet has no USDC. Free answers need no money.';

interface Output {
  stdout: (text: string) => void;
}

type Fail = (entry: CliFailureEntry, message: string) => void;

interface BuyerContext {
  address: string;
  network: SolanaNetwork | undefined;
  balance: BuyerBalanceReport | undefined;
  channels: ChannelMoney | undefined;
  maxSpend: string | undefined;
  priceLimits: string | undefined;
}

export const CHANNEL_NOTES = {
  OPENING: 'opening',
  RECHARGING: 'recharging',
  CONFIRMING: 'confirming a payment',
  CLOSING: 'closing, the rest returns to your wallet',
} as const;
export type ChannelNote = (typeof CHANNEL_NOTES)[keyof typeof CHANNEL_NOTES];

export interface ChannelMoney {
  totalAtomic: bigint;
  notes: ChannelNote[];
  holdsMoney: boolean;
}

function channelNote(row: BuyerChannelRow): ChannelNote | undefined {
  if (row.returnsAtomic === null) return CHANNEL_NOTES.CONFIRMING;
  if (row.depositPending || row.state === BUYER_CHANNEL_STATES.OPENING)
    return CHANNEL_NOTES.OPENING;
  if (row.state === BUYER_CHANNEL_STATES.RECHARGING)
    return CHANNEL_NOTES.RECHARGING;
  if (
    row.state === BUYER_CHANNEL_STATES.EXPIRED ||
    row.state === BUYER_CHANNEL_STATES.RETURNING
  )
    return CHANNEL_NOTES.CLOSING;
  return undefined;
}

export interface HeldChannel {
  row: BuyerChannelRow;
  heldAtomic: bigint;
}

export function channelMoney(channels: readonly HeldChannel[]): ChannelMoney {
  let totalAtomic = 0n;
  let holdsMoney = false;
  const found = new Set<ChannelNote>();
  for (const { row, heldAtomic } of channels) {
    if (row.state === BUYER_CHANNEL_STATES.CLOSED || heldAtomic === 0n)
      continue;
    const note = channelNote(row);
    if (note || row.returnsAtomic === null) {
      if (note) found.add(note);
      holdsMoney = true;
      continue;
    }
    const returns = BigInt(row.returnsAtomic);
    totalAtomic += returns;
    if (returns > 0n) holdsMoney = true;
  }
  const notes = Object.values(CHANNEL_NOTES).filter((note) => found.has(note));
  return { totalAtomic, notes, holdsMoney };
}

function parseQuickstartArgs(
  argv: readonly string[],
): { json: boolean } | undefined {
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: { json: { type: 'boolean', default: false } },
      allowPositionals: false,
    });
    return { json: values.json === true };
  } catch {
    return undefined;
  }
}

async function readChannelMoney(
  rpcUrl: string,
  mint: string,
): Promise<ChannelMoney | undefined> {
  try {
    const rows = await listBuyerChannels(process.env, Date.now());
    const sent = rows.filter(
      (row) => row.channelId && row.state !== BUYER_CHANNEL_STATES.CLOSED,
    );
    const held = await Promise.all(
      sent.map(async (row) => ({
        row,
        held: await buyerUsdcBalance(row.channelId, rpcUrl, mint),
      })),
    );
    const channels: HeldChannel[] = [];
    for (const { row, held: amount } of held) {
      if (amount === null) return undefined;
      channels.push({ row, heldAtomic: BigInt(amount) });
    }
    return channelMoney(channels);
  } catch {
    return undefined;
  }
}

async function loadContext(fail: Fail): Promise<BuyerContext | undefined> {
  let role;
  try {
    role = await loadRole(P2P_ROLES.BUYER, process.env);
  } catch {
    fail(CLI_FAILURE_CODES.CONFIG_MISSING, NO_SETUP);
    return undefined;
  }
  if (role.role !== P2P_ROLES.BUYER) {
    fail(CLI_FAILURE_CODES.CONFIG_INVALID, 'This home is not a buyer role.');
    return undefined;
  }
  const key = await readBuyerKeyFile(process.env);
  if (key === null) {
    fail(CLI_FAILURE_CODES.CONFIG_MISSING, NO_WALLET);
    return undefined;
  }
  try {
    if (key.address !== role.buyer) {
      fail(
        CLI_FAILURE_CODES.CONFIG_INVALID,
        'Wallet key does not match the buyer role. Run `gyblos buyer doctor`.',
      );
      return undefined;
    }
    const network = await roleNetwork(P2P_ROLES.BUYER, process.env);
    let balance: BuyerBalanceReport | undefined;
    try {
      balance = await buyerBalanceReport(process.env);
      if (balance.wallet !== key.address) {
        fail(
          CLI_FAILURE_CODES.CONFIG_INVALID,
          'Balance wallet does not match the wallet key. Run `gyblos buyer doctor`.',
        );
        return undefined;
      }
    } catch {
      balance = undefined;
    }
    const config = await loadBuyerSelectionConfig(process.env).catch(
      () => undefined,
    );
    return {
      address: role.buyer,
      network,
      balance,
      channels: await readChannelMoney(role.rpcUrl, role.mint),
      maxSpend: config ? missingMaxSpend(config.request.maxAtomic) : undefined,
      priceLimits: config
        ? missingPriceLimits(
            config,
            rolePathIn(process.env, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig),
          )
        : undefined,
    };
  } finally {
    key.bytes.fill(0);
  }
}

function showWallet(ux: Ux, ctx: BuyerContext): void {
  process.stdout.write(`${ux.info('Wallet')}\n`);
  process.stdout.write(`${ux.keyValue('Address', ctx.address)}\n`);
  process.stdout.write(
    `${ux.keyValue('Network', ctx.network ? `Solana ${ctx.network}` : 'Solana unknown')}\n`,
  );
  if (ctx.balance === undefined) {
    process.stdout.write(
      `${ux.keyValue('Balance', ux.warning('unavailable (RPC unreachable)'))}\n`,
    );
  } else {
    const atomic = BigInt(ctx.balance.usdcAtomic);
    const text = `${atomicToUsdc(atomic)} USDC`;
    process.stdout.write(
      `${ux.keyValue('Balance', atomic === 0n ? `${text} ${ux.warning('(empty)')}` : text)}\n`,
    );
  }
  if (ctx.channels !== undefined) {
    const parts: string[] = [];
    if (ctx.channels.totalAtomic > 0n)
      parts.push(`${atomicToUsdc(ctx.channels.totalAtomic)} USDC`);
    parts.push(...ctx.channels.notes);
    if (parts.length > 0)
      process.stdout.write(
        `${ux.keyValue('Open channels', parts.join(' + '))}\n`,
      );
  }
}

function showNextSteps(ux: Ux): void {
  process.stdout.write(`\n${ux.info('Next steps')}\n`);
  process.stdout.write(
    `  ${ux.bold('1.')} Sign in: ${ux.dim('gyblos buyer login')}\n`,
  );
  process.stdout.write(
    `  ${ux.bold('2.')} Start the buyer: ${ux.dim('gyblos buyer start')}\n`,
  );
  process.stdout.write(
    `  ${ux.bold('3.')} In another terminal, create a key: ${ux.dim('gyblos buyer keys create my-key --limit 5')}\n`,
  );
  process.stdout.write(
    `  ${ux.bold('4.')} Save the key in that terminal: ${ux.dim('export GYBLOS_API_KEY="<your key>"')}\n`,
  );
  process.stdout.write(
    `     ${ux.dim('(Windows PowerShell: $env:GYBLOS_API_KEY="<your key>")')}\n`,
  );
  process.stdout.write(
    `  ${ux.bold('5.')} Connect your tool: ${ux.dim('gyblos buyer agent codex --write --token-env GYBLOS_API_KEY')}\n`,
  );
}

export interface QuickstartDeps {
  copy?: (text: string) => Promise<boolean>;
}

export async function quickstartCommand(
  argv: readonly string[],
  deps: QuickstartDeps = {},
): Promise<void> {
  const copy = deps.copy ?? copyToClipboard;
  const output: Output = { stdout: (text) => process.stdout.write(text) };
  const parsed = parseQuickstartArgs(argv);
  const json = parsed ? parsed.json : jsonRequested(argv);
  const ux = createUx({ json, isTTY: process.stdout.isTTY });
  const fail: Fail = (entry, message) => {
    if (json) {
      process.exitCode = jsonFailure(output, entry, message, EXIT.failure);
      return;
    }
    console.error(ux.error(message));
    process.exitCode = EXIT.failure;
  };
  if (!parsed) {
    fail(CLI_FAILURE_CODES.USAGE, USAGE);
    return;
  }
  if (!json) {
    process.stdout.write(`\n${ux.title('Gyblos Buyer Quickstart')}\n\n`);
  }
  const ctx = await loadContext(fail);
  if (!ctx) return;

  const walletAtomic =
    ctx.balance === undefined ? undefined : BigInt(ctx.balance.usdcAtomic);
  const noMoney =
    walletAtomic === 0n &&
    ctx.channels !== undefined &&
    !ctx.channels.holdsMoney;

  if (json) {
    process.exitCode = jsonSuccess(output, {
      address: ctx.address,
      network: ctx.network ?? null,
      balance: ctx.balance
        ? {
            usdcAtomic: ctx.balance.usdcAtomic,
            solLamports: ctx.balance.solLamports,
          }
        : null,
      openChannelsAtomic:
        ctx.channels === undefined || ctx.channels.notes.length > 0
          ? null
          : ctx.channels.totalAtomic.toString(),
      needsMax: ctx.maxSpend !== undefined,
      needsPriceLimits: ctx.priceLimits !== undefined,
    });
    return;
  }

  showWallet(ux, ctx);
  void copy(ctx.address).then((copied) => {
    if (copied)
      process.stdout.write(ux.dim('  (address copied to clipboard)\n'));
  });

  if (noMoney) {
    process.stdout.write(`\n${ux.warning(NO_MONEY)}\n`);
    process.stdout.write(
      `To pay for answers, send USDC on Solana ${ctx.network ?? 'unknown'} to:\n`,
    );
    process.stdout.write(`  ${ux.bold(ctx.address)}\n`);
    if (ctx.maxSpend) process.stdout.write(`${ctx.maxSpend}\n`);
    if (ctx.priceLimits)
      process.stdout.write(`${capitalizedFirst(ctx.priceLimits)}\n`);
    showNextSteps(ux);
    return;
  }
  if (ctx.maxSpend) process.stdout.write(`\n${ctx.maxSpend}\n`);
  if (ctx.priceLimits)
    process.stdout.write(`${capitalizedFirst(ctx.priceLimits)}\n`);
  showNextSteps(ux);
}
