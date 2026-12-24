import { parseArgs } from 'node:util';

import { buyerBalanceReport } from '@gyblos/buyer/buyer-balance';
import { readBuyerKeyFile } from '@gyblos/node/buyer-payer';
import { loadRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { copyToClipboard } from './cli-clipboard';
import { createUx, type Ux } from './cli-ux';
import { EXIT } from './constants';

const USAGE =
  'Usage: gyblos buyer quickstart [--dry-run] [--free-only] [--json]';
const USDC_DECIMALS = 1_000_000n;
const USDC_FRACTION_DIGITS = 6;

interface QuickstartOptions {
  dryRun: boolean;
  freeOnly: boolean;
  json: boolean;
}

function parseQuickstartArgs(
  argv: readonly string[],
): QuickstartOptions | undefined {
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        'dry-run': { type: 'boolean', default: false },
        'free-only': { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
    return {
      dryRun: values['dry-run'] === true,
      freeOnly: values['free-only'] === true,
      json: values.json === true,
    };
  } catch {
    return undefined;
  }
}

function formatUsdc(atomic: string): string {
  const value = BigInt(atomic);
  const whole = value / USDC_DECIMALS;
  const fraction = value % USDC_DECIMALS;
  if (fraction === 0n) return whole.toString();
  const fracStr = fraction
    .toString()
    .padStart(USDC_FRACTION_DIGITS, '0')
    .replace(/0+$/, '');
  return `${whole}.${fracStr}`;
}

function showWallet(
  ux: Ux,
  address: string,
  network: string,
  balance: Awaited<ReturnType<typeof buyerBalanceReport>> | undefined,
  freeOnly: boolean,
): boolean {
  process.stdout.write(`${ux.info('Wallet')}\n`);
  process.stdout.write(`${ux.keyValue('Address', address)}\n`);

  if (freeOnly) {
    process.stdout.write(`${ux.keyValue('Mode', 'free models only')}\n`);
    return true;
  }

  if (!balance) {
    process.stdout.write(
      `${ux.keyValue('Balance', ux.warning('unavailable (RPC unreachable)'))}\n`,
    );
    return true;
  }

  const hasBalance = BigInt(balance.usdcAtomic) > 0n;
  const balanceText = `${formatUsdc(balance.usdcAtomic)} USDC`;
  process.stdout.write(
    `${ux.keyValue('Balance', hasBalance ? balanceText : `${balanceText} ${ux.warning('(empty)')}`)}\n`,
  );
  process.stdout.write(`${ux.keyValue('Network', network)}\n`);

  if (!hasBalance) {
    process.stdout.write(`\n${ux.warning('No USDC balance detected.')}\n`);
    process.stdout.write(
      `\n  To use paid inference, send ${network} USDC to:\n`,
    );
    process.stdout.write(`  ${ux.bold(address)}\n`);
    process.stdout.write(
      `\n  Then run: ${ux.bold('gyblos buyer quickstart')}\n`,
    );
    process.stdout.write(
      `\n  Or run with ${ux.bold('--free-only')} for free models only.\n`,
    );
    return false;
  }
  return true;
}

interface BuyerContext {
  role: Awaited<ReturnType<typeof loadRole>> & { role: typeof P2P_ROLES.BUYER };
  address: string;
  balance: Awaited<ReturnType<typeof buyerBalanceReport>> | undefined;
}

async function loadBuyerContext(
  ux: Ux,
  freeOnly: boolean,
): Promise<BuyerContext | undefined> {
  let role;
  try {
    role = await loadRole(P2P_ROLES.BUYER, process.env);
  } catch {
    console.error(
      ux.error('No buyer setup found. Run `gyblos buyer init` first.'),
    );
    process.exitCode = EXIT.failure;
    return undefined;
  }

  if (role.role !== P2P_ROLES.BUYER) {
    console.error(ux.error('This home is not a buyer role.'));
    process.exitCode = EXIT.failure;
    return undefined;
  }

  const key = await readBuyerKeyFile(process.env);
  if (key === null) {
    console.error(ux.error('No wallet found. Run `gyblos buyer init` first.'));
    process.exitCode = EXIT.failure;
    return undefined;
  }

  let balance: Awaited<ReturnType<typeof buyerBalanceReport>> | undefined;
  try {
    if (key.address !== role.buyer) {
      console.error(
        ux.error(
          'Wallet key does not match the buyer role. Run `gyblos buyer doctor`.',
        ),
      );
      process.exitCode = EXIT.failure;
      return undefined;
    }

    if (!freeOnly) {
      try {
        balance = await buyerBalanceReport(process.env);
        if (balance.wallet !== key.address) {
          console.error(
            ux.error(
              'Balance wallet does not match the wallet key. Run `gyblos buyer doctor`.',
            ),
          );
          process.exitCode = EXIT.failure;
          return undefined;
        }
      } catch {
        balance = undefined;
      }
    }
  } finally {
    key.bytes.fill(0);
  }

  return { role, address: role.buyer, balance };
}

function showNextSteps(ux: Ux): void {
  process.stdout.write(`\n${ux.info('Next steps')}\n`);
  process.stdout.write(`  ${ux.bold('1.')} Start the buyer endpoint:\n`);
  process.stdout.write(`     ${ux.dim('gyblos buyer start')}\n`);
  process.stdout.write(
    `  ${ux.bold('2.')} Create an API key (in another terminal):\n`,
  );
  process.stdout.write(
    `     ${ux.dim('gyblos buyer keys create my-key --limit 5')}\n`,
  );
  process.stdout.write(`  ${ux.bold('3.')} Connect your tool:\n`);
  process.stdout.write(`     ${ux.dim('gyblos buyer agent codex --write')}\n`);
}

export async function quickstartCommand(
  argv: readonly string[],
): Promise<void> {
  const options = parseQuickstartArgs(argv);
  if (!options) {
    console.error(USAGE);
    process.exitCode = EXIT.failure;
    return;
  }

  const ux = createUx({ json: options.json, isTTY: process.stdout.isTTY });

  if (!options.json) {
    process.stdout.write(`\n${ux.title('Gyblos Buyer Quickstart')}\n\n`);
  }

  const context = await loadBuyerContext(ux, options.freeOnly);
  if (!context) return;

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({
        address: context.address,
        balance: context.balance
          ? {
              usdcAtomic: context.balance.usdcAtomic,
              solLamports: context.balance.solLamports,
              network: context.balance.network,
            }
          : null,
        dryRun: options.dryRun,
        freeOnly: options.freeOnly,
      })}\n`,
    );
    return;
  }

  const network = context.balance?.network ?? 'unknown';
  const canProceed = showWallet(
    ux,
    context.address,
    network,
    context.balance,
    options.freeOnly,
  );

  if (!options.freeOnly) {
    void copyToClipboard(context.address).then((copied) => {
      if (copied)
        process.stdout.write(ux.dim('  (address copied to clipboard)\n'));
    });
  }

  if (!canProceed) {
    process.exitCode = EXIT.failure;
    return;
  }

  showNextSteps(ux);
}
