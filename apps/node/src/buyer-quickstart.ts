import { parseArgs } from 'node:util';

import {
  buyerBalanceReport,
  type BuyerBalanceReport,
} from '@gyblos/buyer/buyer-balance';
import { loadBuyerSelectionConfig } from '@gyblos/buyer/buyer-config-file';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import type { SolanaNetwork } from '@gyblos/config/network';
import { listBuyerChannels } from '@gyblos/node/buyer-channels';
import { readBuyerKeyFile } from '@gyblos/node/buyer-payer';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import { loadRole, roleNetwork } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { missingMaxSpend, missingPriceLimits } from './buyer-init-text';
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
  openChannelsAtomic: bigint | undefined;
  maxSpend: string | undefined;
  priceLimits: string | undefined;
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

async function openChannelsTotal(): Promise<bigint | undefined> {
  try {
    const rows = await listBuyerChannels(process.env, Date.now());
    return rows.reduce(
      (total, row) =>
        row.state === BUYER_CHANNEL_STATES.OPEN && row.returnsAtomic !== null
          ? total + BigInt(row.returnsAtomic)
          : total,
      0n,
    );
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
      openChannelsAtomic: await openChannelsTotal(),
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
  if (ctx.openChannelsAtomic !== undefined && ctx.openChannelsAtomic > 0n) {
    process.stdout.write(
      `${ux.keyValue('Open channels', `${atomicToUsdc(ctx.openChannelsAtomic)} USDC`)}\n`,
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

export async function quickstartCommand(
  argv: readonly string[],
): Promise<void> {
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
  const hasWalletUsdc = walletAtomic !== undefined && walletAtomic > 0n;
  const hasChannelUsdc =
    ctx.openChannelsAtomic !== undefined && ctx.openChannelsAtomic > 0n;
  const noMoney =
    walletAtomic !== undefined &&
    !hasWalletUsdc &&
    ctx.openChannelsAtomic !== undefined &&
    !hasChannelUsdc;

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
      openChannelsAtomic: ctx.openChannelsAtomic?.toString() ?? null,
      needsMax: ctx.maxSpend !== undefined,
      needsPriceLimits: ctx.priceLimits !== undefined,
    });
    return;
  }

  showWallet(ux, ctx);
  void copyToClipboard(ctx.address).then((copied) => {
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
    if (ctx.priceLimits) process.stdout.write(`${ctx.priceLimits}\n`);
    process.exitCode = EXIT.failure;
    return;
  }
  if (ctx.maxSpend) process.stdout.write(`\n${ctx.maxSpend}\n`);
  if (ctx.priceLimits) process.stdout.write(`${ctx.priceLimits}\n`);
  showNextSteps(ux);
}
