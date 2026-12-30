// Owns the free buyer process lifetime. Importing this entry creates no endpoint, timer or files.
import { parseArgs } from 'node:util';

import {
  FREE_BUYER_CODES,
  FREE_BUYER_STARTUP,
  PAID_BUYER,
  SELLER_FAILURES,
  type FreeBuyerStartupReason,
} from '@gyblos/buyer/constants';
import {
  FreeBuyerStartupError,
  startFreeBuyer,
} from '@gyblos/buyer/free-startup';
import { HIDDEN_VALUES } from '@gyblos/buyer/secret-constants';
import type { SellerFailure } from '@gyblos/buyer/seller-failures';
import {
  FREE_OUTPUT_TOKENS,
  PORTS,
  ROLE_FILES,
  type HomeEnvironment,
} from '@gyblos/config';
import { BUYER_DEPOSIT_MINIMUM_HINT } from '@gyblos/config/batch-session';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { shutdownSignal } from '@gyblos/runtime';
import type { RelayConfigurationCode } from '@gyblos/transport-iroh/constants';
import { RelayConfigurationError } from '@gyblos/transport-iroh/relays';

import {
  busyBuyer,
  missingBuyer,
  UNREADABLE_RECORDS,
} from './buyer-home-state';
import {
  listingFlags,
  listingOptions,
  validListingFlags,
} from './buyer-listing-options';
import { unsafeBuyerHome } from './buyer-unsafe-home';
import { CLI_FAILURE_CODES } from './cli-constants';

const BUYER_DOCS = 'docs/running-a-node.md "Free v2 buyer endpoint"';
// Next steps by reason; static text only, never a path from the environment.
const HINTS: Readonly<Record<FreeBuyerStartupReason, string>> = {
  [FREE_BUYER_STARTUP.TELEMETRY_CONFIG]:
    'check GYBLOS_CONFIG or ./config.toml; telemetry.file must be a boolean',

  [FREE_BUYER_STARTUP.ROLE_MISSING]:
    'run `gyblos buyer init` first; if buyer settings already exist, run `gyblos setup --role buyer --mint <their asset>`',
  [FREE_BUYER_STARTUP.ROLE_INVALID]:
    'the buyer role directory or role.json is invalid (owner, mode or content)',
  [FREE_BUYER_STARTUP.NOT_BUYER]:
    'the role.json in the buyer directory does not describe a buyer',
  [FREE_BUYER_STARTUP.SELECTION_MISSING]: `create config.toml in the buyer home (.local/gyblos/buyer by default); see ${BUYER_DOCS}`,
  [FREE_BUYER_STARTUP.DEPOSIT_MINIMUM]: BUYER_DEPOSIT_MINIMUM_HINT,
  [FREE_BUYER_STARTUP.SESSION_REQUIRED]: `paid settings require a [channels] table in the buyer config.toml. Set deposit_usdc and lifetime_ms as described in docs/payment-sessions.md#explicit-startup-policy`,
  [FREE_BUYER_STARTUP.CHANNEL_ID_RETIRED]:
    'remove channel_id from [channels] in the buyer config.toml; when_exhausted = "stop" now uses any channel that is still open and opens no new one',
  [FREE_BUYER_STARTUP.TOTAL_DEPOSIT_RETIRED]:
    'remove total_deposit_usdc from [channels] in the buyer config.toml; the wallet balance and the continue limit (continue_budget_usdc) now bound deposits across sellers, and max_channels caps how many channels are open at once',
  [FREE_BUYER_STARTUP.SELECTION_INVALID]: `the buyer config.toml is not valid; compare it with ${BUYER_DOCS}`,
  [FREE_BUYER_STARTUP.STATS_INVALID]:
    'selection-stats.json in the buyer home is unreadable or invalid',
  [FREE_BUYER_STARTUP.DISCOVERY_STATE]:
    'discovery-state-v2.json in the buyer home is unavailable; see docs/discovery.md',
  [FREE_BUYER_STARTUP.IDENTITY_STATE]:
    'the buyer identity state or its configuration is unavailable',
  [FREE_BUYER_STARTUP.MAX_TOKENS]: `request.max_tokens in the buyer config.toml must be at most ${FREE_OUTPUT_TOKENS.max}`,
  [FREE_BUYER_STARTUP.REASONING]:
    'request.reasoning must be "off" and request.lowest_reasoning unset',
  [FREE_BUYER_STARTUP.NODE_KEY]:
    'node.key is missing, unreadable or does not match role.json',
  [FREE_BUYER_STARTUP.PORT_IN_USE]: `port ${PORTS.buyerProxy} is in use; stop the process using it first`,
  [FREE_BUYER_STARTUP.PAID_NETWORK]:
    'request.network and request.asset must match the network of the role mint (mainnet for mainnet USDC, devnet otherwise), and role.json rpcUrl must serve that network',
  [FREE_BUYER_STARTUP.PAID_MODEL]:
    'a model with a pinned tokenizer is bought recounted, never on declared usage; other models are bought only on declared usage',
  [FREE_BUYER_STARTUP.PAID_MODELS]:
    'this explicit paid entry serves only request.selection; remove models or use the automatic buyer',
  [FREE_BUYER_STARTUP.PAID_KEY]:
    'the buyer wallet key is missing, unreadable or does not match role.json',
  [FREE_BUYER_STARTUP.SELLER_UNKNOWN]:
    'the --seller nodeId is not one of the configured sellers; run `gyblos buyer sellers` to list them',
  [FREE_BUYER_STARTUP.TOKENIZER]:
    'the public tokenizer is missing or altered; run `gyblos buyer setup` for the shared Qwen3 profile or `gyblos tokenizer --model <model>` for another pinned one',
  [FREE_BUYER_STARTUP.JOURNAL]: UNREADABLE_RECORDS,
  [FREE_BUYER_STARTUP.LOGIN_REQUIRED]:
    'sign in with `gyblos buyer login`, then retry',
  [FREE_BUYER_STARTUP.PAID_TOKEN]: `${PAID_BUYER.tokenFile} in the buyer home must be a private (0600) regular file you own holding a token; remove it to generate a new one`,
  [FREE_BUYER_STARTUP.HIDDEN_VALUES]: `${ROLE_FILES.buyerHiddenValues} in the buyer home must be a private (0600) regular file you own with at most ${HIDDEN_VALUES.maxValues} lines of ${HIDDEN_VALUES.minCharacters} to ${HIDDEN_VALUES.maxCharacters} characters each`,
  [FREE_BUYER_STARTUP.UNKNOWN]: 'unexpected startup failure',
};
const RELAY_HINT =
  'check GYBLOS_RELAYS and, if set, GYBLOS_RELAY_TOKEN (docs/running-a-node.md "Relays")';

export const startupHint = (reason: FreeBuyerStartupReason) => HINTS[reason];

export function startupReason(
  error: unknown,
): FreeBuyerStartupReason | RelayConfigurationCode {
  if (error instanceof FreeBuyerStartupError) return error.reason;
  if (
    error instanceof NodeError &&
    error.code === NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE
  )
    return FREE_BUYER_STARTUP.JOURNAL;
  if (
    error instanceof NodeError &&
    error.code === NODE_ERROR_CODES.NODE_CONFIG_INVALID
  )
    return FREE_BUYER_STARTUP.TELEMETRY_CONFIG;
  if (error instanceof RelayConfigurationError) return error.code;
  return FREE_BUYER_STARTUP.UNKNOWN;
}
export function startupMessage(error: unknown) {
  const reason = startupReason(error);
  const hint =
    reason in HINTS ? HINTS[reason as FreeBuyerStartupReason] : RELAY_HINT;
  return `Could not start the buyer: ${hint}`;
}

export async function startupFailure(
  error: unknown,
  environment: HomeEnvironment = process.env,
) {
  const reason = startupReason(error);
  const home =
    (await unsafeBuyerHome(environment)) ??
    (reason === FREE_BUYER_STARTUP.ROLE_MISSING
      ? await missingBuyer(environment)
      : await busyBuyer(error, environment));
  if (home)
    return { entry: home.entry, message: home.cause, reason: home.code };
  return {
    entry:
      reason === FREE_BUYER_STARTUP.LOGIN_REQUIRED
        ? CLI_FAILURE_CODES.CREDENTIALS_REJECTED
        : CLI_FAILURE_CODES.CONFIG_INVALID,
    message: startupMessage(error),
    reason,
  };
}

// One stderr line per seller that dropped out of a selection: a short NodeId, the phase and a code.
// One line per seller that dropped out; when the failure cooled it down, when it will be tried again
// (e.g. `retry_in=60s`), which grows while the seller keeps failing.
export function sellerFailureLine(failure: SellerFailure, now = Date.now()) {
  return [
    SELLER_FAILURES.LINE,
    failure.nodeId.slice(0, SELLER_FAILURES.nodeIdChars),
    failure.phase,
    failure.code,
    ...(failure.retryAt
      ? [
          `retry_in=${Math.max(0, Math.round((failure.retryAt - now) / SELLER_FAILURES.msPerSecond))}s`,
        ]
      : []),
  ].join(' ');
}

// Starts a buyer; the free one unless `pnpm buyer` picked the paid one.
type BuyerStarter = (options: {
  onSellerFailure: (failure: SellerFailure) => void;
}) => Promise<{ close(): Promise<void> }>;

function parseFreeArgs(argv: readonly string[] | undefined) {
  try {
    const parsed = parseArgs({
      args: [...(argv ?? [])],
      options: {
        seller: { type: 'string' },
        'no-auto-channel': { type: 'boolean', default: false },
        ...listingFlags,
        prepare: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
    if (!validListingFlags(parsed.values)) throw new Error();
    return parsed;
  } catch {
    console.error(
      "Usage: gyblos buyer start|free [--seller <nodeId>] [--no-auto-channel] [--accept-price-change | --seller <nodeId> --price-tolerance 5 | --auto-price-ceilings]; start --seller <nodeId> --prepare opens that seller's paid channel before the first question\n",
    );
    process.exitCode = 1;
    return undefined;
  }
}

export async function main(
  start: BuyerStarter = startFreeBuyer,
  argv?: readonly string[],
) {
  const parsed = parseFreeArgs(argv);
  if (!parsed) return;
  if (parsed.values.prepare && parsed.values.seller === undefined) {
    console.error(
      'Usage: gyblos buyer start --seller <nodeId> --prepare (the channel to prepare needs a seller)\n',
    );
    process.exitCode = 1;
    return;
  }
  let host: Awaited<ReturnType<BuyerStarter>>;
  try {
    host = await start({
      onSellerFailure: (failure) => console.error(sellerFailureLine(failure)),
      ...(parsed.values.seller !== undefined
        ? { pinnedNodeId: parsed.values.seller }
        : {}),
      ...(parsed.values.prepare
        ? {
            prepareChannel: true,
            onPreparationFailure: (reason: string) =>
              console.error(`Channel not prepared: ${reason}`),
          }
        : {}),
      ...(parsed.values['no-auto-channel'] ? { automaticChannels: false } : {}),
      ...listingOptions(parsed.values, (line) => console.error(line)),
    });
  } catch (error) {
    console.error((await startupFailure(error)).message);
    process.exitCode = 1;
    return;
  }
  const shutdown = shutdownSignal();
  try {
    await shutdown.signalled;
  } finally {
    try {
      await host.close();
    } catch {
      console.error(FREE_BUYER_CODES.INTERNAL);
      process.exitCode = 1;
    } finally {
      shutdown.dispose();
    }
  }
}
