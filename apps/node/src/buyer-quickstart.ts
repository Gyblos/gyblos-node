import { buyerBalanceReport } from '@gyblos/buyer/buyer-balance';
import { startFreeBuyer } from '@gyblos/buyer/free-startup';
import { paidToken } from '@gyblos/buyer/paid-token';
import { PAID_BUYER } from '@gyblos/buyer/constants';
import { readBuyerKeyFile } from '@gyblos/node/buyer-payer';
import { loadRole, rolePath } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { copyToClipboard } from './cli-clipboard';
import { jsonArguments } from './cli-json';
import { createUx, type Ux } from './cli-ux';
import { EXIT } from './constants';

const USAGE =
  'Usage: gyblos buyer quickstart [--dry-run] [--free-only] [--json]';
const USDC_DECIMALS = 1_000_000n;
const API_KEYS_PATH = '/v1/gyblos/api-keys';
const API_KEY_TIMEOUT_MS = 10_000;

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
): boolean {
  process.stdout.write(`${ux.info('Wallet')}\n`);
  process.stdout.write(`${ux.keyValue('Address', address)}\n`);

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
    return false;
  }
  return true;
}

async function createApiKey(
  url: string,
  token: string,
  name: string,
): Promise<{ id: string; secret: string } | undefined> {
  try {
    const response = await fetch(`${url}${API_KEYS_PATH}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ action: 'create', name, limitAtomic: '0' }),
      signal: AbortSignal.timeout(API_KEY_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const data = (await response.json()) as {
      created?: { id: string; secret: string };
    };
    return data.created;
  } catch {
    return undefined;
  }
}

async function startEndpointAndCreateKey(
  ux: Ux,
): Promise<{ host: Awaited<ReturnType<typeof startFreeBuyer>>; apiKey: { id: string; secret: string } | undefined } | undefined> {
  process.stdout.write(`\n${ux.info('Starting buyer endpoint...')}\n`);

  let host: Awaited<ReturnType<typeof startFreeBuyer>>;
  try {
    host = await startFreeBuyer({
      onSellerFailure: (failure) =>
        console.error(ux.dim(`  seller: ${failure}`)),
    });
  } catch (error) {
    console.error(
      ux.error(
        `Could not start the buyer: ${error instanceof Error ? error.message : 'unknown error'}`,
      ),
    );
    process.exitCode = EXIT.failure;
    return undefined;
  }

  process.stdout.write(`${ux.success(`Endpoint running at ${host.url}`)}\n`);

  const tokenPath = rolePath(P2P_ROLES.BUYER, PAID_BUYER.tokenFile);
  let token: string;
  try {
    token = await paidToken(tokenPath);
  } catch {
    console.error(ux.error('Could not read the operator token.'));
    await host.close();
    process.exitCode = EXIT.failure;
    return undefined;
  }

  process.stdout.write(`\n${ux.info('Creating API key...')}\n`);
  const apiKey = await createApiKey(host.url, token, 'quickstart');
  return { host, apiKey };
}

function showReadyBox(
  ux: Ux,
  url: string,
  apiKey: { id: string; secret: string } | undefined,
): void {
  if (!apiKey) {
    console.error(
      ux.error('Could not create an API key. The buyer endpoint may need paid mode.'),
    );
    process.stdout.write(
      `\n${ux.dim('The endpoint is running. Create a key later with:')}\n`,
    );
    process.stdout.write(`  ${ux.bold('gyblos buyer keys create <name>')}\n`);
    return;
  }

  void copyToClipboard(apiKey.secret);
  process.stdout.write(
    `\n${ux.box([
      '  Your Gyblos endpoint is ready!',
      '',
      `  Base URL:  ${url}`,
      `  API Key:   ${apiKey.secret}`,
      '',
      '  Connect your tool:',
      '    gyblos buyer agent codex --write',
      '    gyblos buyer agent claude --write',
      '',
      '  Press Ctrl+C to stop the endpoint.',
    ])}\n`,
  );
  process.stdout.write(ux.dim('  (API key copied to clipboard)\n'));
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

  const canProceed = showWallet(ux, key.address, balance, options.freeOnly);

  void copyToClipboard(key.address).then((copied) => {
    if (copied)
      process.stdout.write(ux.dim('  (address copied to clipboard)\n'));
  });

  if (!canProceed) {
    process.exitCode = EXIT.failure;
    return;
  }

  if (options.dryRun) {
    process.stdout.write(`\n${ux.dim('[dry-run] Stopping here.')}\n`);
    return;
  }

  const result = await startEndpointAndCreateKey(ux);
  if (!result) return;

  showReadyBox(ux, result.host.url, result.apiKey);

  const shutdown = new Promise<void>((resolve) => {
    process.on('SIGINT', () => resolve());
    process.on('SIGTERM', () => resolve());
  });
  process.stdout.write(
    `\n${ux.dim('Endpoint running. Press Ctrl+C to stop.')}\n`,
  );
  await shutdown;
  await result.host.close();
}
