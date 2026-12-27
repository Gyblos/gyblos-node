import { parseArgs } from 'node:util';

import { BUYER_WALLET_COMMANDS } from '@gyblos/buyer/command-constants';
import { readBuyerKeyFile } from '@gyblos/node/buyer-payer';
import { loadRole, roleNetwork } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { copyToClipboard } from './cli-clipboard';
import { CLI_FAILURE_CODES, type CliFailureEntry } from './cli-constants';
import { jsonFailure, jsonRequested, jsonSuccess } from './cli-json';
import { createUx, type Ux } from './cli-ux';
import { EXIT } from './constants';

const USAGE = 'Usage: gyblos buyer wallet address [--json]';
const NO_SETUP = 'No buyer setup found. Run `gyblos buyer init` first.';
const NO_WALLET = 'No wallet found. Run `gyblos buyer init` first.';

interface Output {
  stdout: (text: string) => void;
}

function parseWalletArgs(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: { json: { type: 'boolean', default: false } },
      allowPositionals: true,
    });
  } catch {
    return undefined;
  }
}

export interface WalletDeps {
  copy?: (text: string) => Promise<boolean>;
}

export async function walletCommand(
  argv: readonly string[],
  deps: WalletDeps = {},
): Promise<void> {
  const copy = deps.copy ?? copyToClipboard;
  const output: Output = { stdout: (text) => process.stdout.write(text) };
  const parsed = parseWalletArgs(argv);
  const json = parsed ? parsed.values.json === true : jsonRequested(argv);
  const ux = createUx({ json, isTTY: process.stdout.isTTY });
  const fail = (entry: CliFailureEntry, message: string): void => {
    if (json) {
      process.exitCode = jsonFailure(output, entry, message, EXIT.failure);
      return;
    }
    console.error(ux.error(message));
    process.exitCode = EXIT.failure;
  };
  if (parsed === undefined) {
    fail(CLI_FAILURE_CODES.USAGE, USAGE);
    return;
  }
  const [subcommand, ...rest] = parsed.positionals;
  if (subcommand !== BUYER_WALLET_COMMANDS.ADDRESS || rest.length > 0) {
    fail(CLI_FAILURE_CODES.USAGE, USAGE);
    return;
  }

  let role;
  try {
    role = await loadRole(P2P_ROLES.BUYER, process.env);
  } catch {
    fail(CLI_FAILURE_CODES.CONFIG_MISSING, NO_SETUP);
    return;
  }

  if (role.role !== P2P_ROLES.BUYER) {
    fail(CLI_FAILURE_CODES.CONFIG_INVALID, 'This home is not a buyer role.');
    return;
  }

  const key = await readBuyerKeyFile(process.env);
  if (key === null) {
    fail(CLI_FAILURE_CODES.CONFIG_MISSING, NO_WALLET);
    return;
  }

  try {
    if (key.address !== role.buyer) {
      fail(
        CLI_FAILURE_CODES.CONFIG_INVALID,
        'Wallet key does not match the buyer role. Run `gyblos buyer doctor`.',
      );
      return;
    }

    const network = await roleNetwork(P2P_ROLES.BUYER, process.env);
    if (json) {
      process.exitCode = jsonSuccess(output, {
        address: role.buyer,
        network: network ?? null,
      });
      return;
    }
    process.stdout.write(`${ux.title('Wallet Address')}\n`);
    process.stdout.write(`${ux.keyValue('Address', role.buyer)}\n`);
    process.stdout.write(
      `${ux.keyValue('Network', network ? `Solana ${network}` : 'Solana unknown')}\n`,
    );
    void copy(role.buyer).then((copied) => {
      if (copied)
        process.stdout.write(ux.dim('(address copied to clipboard)\n'));
    });
  } finally {
    key.bytes.fill(0);
  }
}
