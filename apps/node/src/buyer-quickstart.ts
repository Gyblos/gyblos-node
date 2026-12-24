import { buyerBalanceReport } from '@gyblos/buyer/buyer-balance';
import { readBuyerKeyFile } from '@gyblos/node/buyer-payer';
import { loadRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { jsonArguments } from './cli-json';
import { createUx, type Ux } from './cli-ux';
import { EXIT } from './constants';

const USAGE =
  'Usage: gyblos buyer quickstart [--dry-run] [--free-only] [--json]';
const USDC_DECIMALS = 1_000_000n;

interface QuickstartOptions {
  dryRun: boolean;
  freeOnly: boolean;
  json: boolean;
}

function parseQuickstartArgs(argv: readonly string[]): QuickstartOptions {
  const { json, args } = jsonArguments(argv);
  return {
    dryRun: args.includes('--dry-run'),
    freeOnly: args.includes('--free-only'),
    json,
  };
}

function formatUsdc(atomic: string): string {
  return (BigInt(atomic) / USDC_DECIMALS).toString();
}

function showWallet(
  ux: Ux,
  address: string,
  balance: Awaited<ReturnType<typeof buyerBalanceReport>> | undefined,
  freeOnly: boolean,
): void {
  process.stdout.write(`${ux.info('Wallet')}\n`);
  process.stdout.write(`${ux.keyValue('Address', address)}\n`);

  if (!balance) {
    process.stdout.write(
      `${ux.keyValue('Balance', ux.warning('unavailable (RPC unreachable)'))}\n`,
    );
    return;
  }

  const hasBalance = BigInt(balance.usdcAtomic) > 0n;
  const balanceText = `${formatUsdc(balance.usdcAtomic)} USDC`;
  process.stdout.write(
    `${ux.keyValue('Balance', hasBalance ? balanceText : `${balanceText} ${ux.warning('(empty)')}`)}\n`,
  );
  process.stdout.write(`${ux.keyValue('Network', balance.network)}\n`);

  if (!hasBalance && !freeOnly) {
    process.stdout.write(`\n${ux.warning('No USDC balance detected.')}\n`);
    process.stdout.write(`\n  To use paid inference, send devnet USDC to:\n`);
    process.stdout.write(`  ${ux.bold(address)}\n`);
    process.stdout.write(
      `\n  Then run: ${ux.bold('gyblos buyer quickstart')}\n`,
    );
    process.stdout.write(
      `\n  Or run with ${ux.bold('--free-only')} for free models only.\n`,
    );
  }
}

export async function quickstartCommand(
  argv: readonly string[],
): Promise<void> {
  const options = parseQuickstartArgs(argv);
  const ux = createUx({ json: options.json, isTTY: process.stdout.isTTY });

  if (!options.json) {
    process.stdout.write(`\n${ux.title('Gyblos Buyer Quickstart')}\n\n`);
  }

  let role;
  try {
    role = await loadRole(P2P_ROLES.BUYER, process.env);
  } catch {
    console.error(
      ux.error('No buyer setup found. Run `gyblos buyer init` first.'),
    );
    process.exitCode = EXIT.failure;
    return;
  }

  if (role.role !== P2P_ROLES.BUYER) {
    console.error(ux.error('This home is not a buyer role.'));
    process.exitCode = EXIT.failure;
    return;
  }

  const key = await readBuyerKeyFile(process.env);
  if (key === null) {
    console.error(ux.error('No wallet found. Run `gyblos buyer init` first.'));
    process.exitCode = EXIT.failure;
    return;
  }

  let balance: Awaited<ReturnType<typeof buyerBalanceReport>> | undefined;
  try {
    balance = await buyerBalanceReport(process.env);
  } catch {
    balance = undefined;
  }

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({
        address: key.address,
        balance: balance
          ? {
              usdcAtomic: balance.usdcAtomic,
              solLamports: balance.solLamports,
              network: balance.network,
            }
          : null,
        dryRun: options.dryRun,
      })}\n`,
    );
    return;
  }

  showWallet(ux, key.address, balance, options.freeOnly);

  if (options.dryRun) {
    process.stdout.write(`\n${ux.dim('[dry-run] Stopping here.')}\n`);
    return;
  }

  process.stdout.write(
    `\n${ux.dim('Run without --dry-run to start the endpoint and create an API key.')}\n`,
  );
}
