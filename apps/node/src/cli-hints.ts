// Short operator hints by static code, shared by `gyblos doctor`, `gyblos seller status` and the daemon's
// one-line startup failure, written as `gyblos <command>` (from a checkout, `pnpm gyblos <command>`).
// Kept apart from the doctor command so the daemon entry does not load it.
import { runMode } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import type { HomeEnvironment } from '@gyblos/config/home';
import type { SolanaNetwork } from '@gyblos/config/network';
import {
  DOCTOR_CODES,
  FEE_PAYER_FUNDING,
  NODE_ERROR_CODES,
} from '@gyblos/node/constants';
import type { DoctorResultCode } from '@gyblos/node/seller-doctor';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  type SessionCode,
} from '@gyblos/protocol/payment-session';
import { RELAY_CONFIGURATION_CODES } from '@gyblos/transport-iroh/constants';

import { commandsFor, solFunding } from './cli-next';
import { SELLER_DOCS } from './constants';

type HintedCode = DoctorResultCode | SessionCode;

const SEE_STARTUP = `see ${SELLER_DOCS.REJECTED}`;
const KEYS_LOST =
  'a key file of this home is missing: restore it from your backup, because `gyblos setup` cannot create the same key again';
const RECORDS_UNVERIFIED =
  'a payment record of this seller could not be verified: it may be missing or damaged, or Solana did not answer. Keep every file and start again; if it repeats, ask in the Gyblos Telegram (https://t.me/gyblos); never delete them';
// Short operator hints by code; codes without one are explained in the docs.
const HINTS: Readonly<Partial<Record<HintedCode, string>>> = {
  [NODE_ERROR_CODES.SELLER_ROLE_MISSING]:
    'this seller has no keys yet: run `gyblos doctor`, which prints the setup command',
  [SESSION_CODES.UNAVAILABLE]:
    'the payment records of this seller are in use or cannot be read: stop any other seller that uses this home and start again. If there is none, a record may be damaged: keep every file and ask in the Gyblos Telegram (https://t.me/gyblos); never delete them',
  [SESSION_CODES.UNVERIFIED]: RECORDS_UNVERIFIED,
  [SESSION_CODES.BINDING]: RECORDS_UNVERIFIED,
  [SESSION_CODES.INVALID]: RECORDS_UNVERIFIED,
  [NODE_ERROR_CODES.SELLER_ROLE_NOT_SELLER]:
    'this home holds a buyer role; a seller needs its own GYBLOS_HOME',
  [NODE_ERROR_CODES.ROLE_KEYS_MISSING]: KEYS_LOST,
  [DOCTOR_CODES.ROLE_NOT_SELLER]:
    'this home holds a buyer role; a seller needs its own GYBLOS_HOME',
  [DOCTOR_CODES.KEYS_MISSING]: KEYS_LOST,
  [DOCTOR_CODES.KEY_PERMISSIONS]:
    'key files must be regular single-link files owned by you, mode 0600 (on Windows: only your account may open the home, the seller folder and the keys; `gyblos setup` again restricts the seller folder and keys, and a GYBLOS_HOME others can open must be moved; this also shows when PowerShell is blocked and the permissions cannot be read)',
  [DOCTOR_CODES.SEQUENCE_LOCK_PRESENT]: `a leftover public-sequence lock blocks publishing; stop every seller that uses this home, then follow ${SELLER_DOCS.SEQUENCE_LOCK}`,
  [NODE_ERROR_CODES.PUBLIC_SEQUENCE_UNAVAILABLE]:
    'the seller directory must be mode 0700 and its public-sequence file valid',
  [DOCTOR_CODES.TOKENIZER_UNAVAILABLE]:
    'run `gyblos tokenizer` for the shared Qwen3 profile, or `gyblos tokenizer --model <model>` for another pinned one',
  [ENGINE_ERROR_CODES.UNAVAILABLE]:
    'start the engine at the offer URL with its model; for Ollama, `ollama pull qwen3:0.6b`, and `ollama list` must show ID 7df6b6e09427; for an API, check upstream_model is listed',
  [ENGINE_ERROR_CODES.TIMEOUT]:
    'the engine at the offer URL did not answer in time; check that it is running',
  [ENGINE_ERROR_CODES.AUTH]:
    'the engine refused the API key; check the variable named by api_key_env',
  [ENGINE_ERROR_CODES.REJECTED]:
    "the engine refused the request; check the engine URL, API key and upstream_model, and that the model accepts this offer's thinking switch and reasoning levels",
  [ENGINE_ERROR_CODES.QUOTA_EXHAUSTED]:
    'the API account has no credit left; free offers stop until it is topped up',
  [ENGINE_ERROR_CODES.RATE_LIMITED]:
    'the API is rate limiting this key; try again later or raise its limit',
  [ENGINE_ERROR_CODES.INVALID_RESPONSE]:
    'the engine answered without usable text; if the model thinks before it answers, turn thinking off for this offer',
  [NODE_ERROR_CODES.SELLER_MEMORY_HEADROOM]:
    'too little free memory for the seller: this machine and the service memory limit each need 1.5 GiB free (0.5 GiB when the engine is kind openai), and a Mac normal memory pressure; free memory or raise --memory',
  [NODE_ERROR_CODES.SELLER_ENGINE_WARMUP_FAILED]:
    'the check of the engine and this machine failed; engine-readiness.json in the seller folder holds its reason',
  [DOCTOR_CODES.CGROUP_V2_REQUIRED]:
    "the seller reads this machine's free memory through cgroup v2 and its memory controller, and this Linux does not offer both; `cat /sys/fs/cgroup/cgroup.controllers` must list memory. Use a distribution release that has them on by default, or turn them on and restart the machine",
  [DOCTOR_CODES.NOT_CHECKED]: 'fix the failures above first',
  [DOCTOR_CODES.REMOTE_ENGINE_NOT_CHECKED]:
    'remote engine; `gyblos doctor --online` lists its models (some providers list them without checking the key)',
  [DOCTOR_CODES.ENGINE_LIMIT_LOWER]:
    'the engine runs fewer requests at once than max_concurrent_requests, so the rest wait inside it; raise the limit of the engine or lower yours',
  [DOCTOR_CODES.CREDITS_NOT_ACCEPTED]:
    'GYBLOS_WELCOME_CREDIT is on, but no offer accepts welcome credits; add [offers.promotions] with accepts_gyblos_credits = true and daily_budget_usd to each designated model',
  [NODE_ERROR_CODES.SELLER_OFFER_API_KEY_MISSING]:
    'set the variable named by api_key_env',
  [NODE_ERROR_CODES.SELLER_OFFER_API_KEY_UNSAFE]:
    'api_key_env must name the provider key itself, never a GYBLOS_* or relay token variable',
  [NODE_ERROR_CODES.SELLER_OFFERS_MISSING]:
    'without a config.toml, run `gyblos seller init`; with one, add an [[offers]] entry to it',
  [NODE_ERROR_CODES.SELLER_PAID_EXECUTION_UNAVAILABLE]:
    'paid offers need the payment chain; list the offer as free',
  [NODE_ERROR_CODES.SELLER_PAYMENT_NETWORK_MISMATCH]:
    'the role RPC must serve the network config.toml names (`gyblos seller rpc set`), and a mainnet seller needs its own home set up with mainnet USDC',
  [DOCTOR_CODES.PAYMENT_ACCOUNTS_UNCHECKED]:
    'the RPC did not answer; startup checks the token accounts again',
  [DOCTOR_CODES.PAYMENT_ACCOUNTS_UNUSABLE]:
    'a payout, fee or fee payer token account is frozen or is not a token account; startup refuses it until it can receive payouts',
  [NODE_ERROR_CODES.SELLER_PAYMENT_DESCRIPTION_INVALID]:
    'the payout must differ from the fee payer and authorizer keys',
  [NODE_ERROR_CODES.NODE_CONFIG_INVALID]:
    'run `gyblos config validate --config <file>` on the GYBLOS_CONFIG file',
  [NODE_ERROR_CODES.LEGACY_LOCAL_LAYOUT]:
    'move the old .local layout first (docs/running-a-node.md)',
  [RELAY_CONFIGURATION_CODES.INVALID_TOKEN]:
    'the relay token must be printable, without spaces',
  [RELAY_CONFIGURATION_CODES.INVALID_TOKEN_LENGTH]:
    'the relay token must be 32-512 characters',
  [RELAY_CONFIGURATION_CODES.INVALID_URLS]: 'relay URLs must be HTTPS origins',
  [NODE_ERROR_CODES.SELLER_RELAY_OFFLINE]:
    'no Gyblos relay answered: check that this machine can reach the internet (HTTPS and UDP 7842)',
  [DOCTOR_CODES.CLOCK_SKEWED]:
    'this clock is over 2 s off the discovery index; turn on automatic time sync (NTP): buyers refuse records issued over 5 s ahead, and a clock behind shortens every quote',
  [DOCTOR_CODES.CLOCK_UNCHECKED]:
    'the discovery index did not report its time quickly; check the connection and run doctor again',
};

const setupCommand = (network: SolanaNetwork) =>
  `run \`gyblos setup --role seller --mint ${solanaChain(network).usdc}\``;

function networkHints(network: SolanaNetwork | undefined) {
  const { sol, faucet } = solFunding(network);
  return {
    [DOCTOR_CODES.ROLE_MISSING]: network
      ? setupCommand(network)
      : 'config.toml is missing or invalid: correct it, or write a new one with `gyblos seller init`, then run `gyblos doctor` again: it prints the setup command',
    [NODE_ERROR_CODES.SELLER_PAYMENT_ROLE_MISSING]: `this seller has no payment keys yet: ${network ? `${setupCommand(network)} again` : 'run `gyblos doctor`, which prints the setup command'} (installed with install.sh: rerun it); it keeps the NodeId and owner. Then fund the fee payer with ${sol}`,
    [NODE_ERROR_CODES.SELLER_PAYMENT_ACCOUNTS_UNAVAILABLE]: `fund the fee payer with ${sol} and check the RPC; startup creates the payout, fee and fee payer token accounts, and refuses a frozen one`,
    [DOCTOR_CODES.PAYMENT_ACCOUNTS_MISSING]: `startup creates the missing payout, fee or fee payer token account, about 0.002 ${sol} each from the fee payer`,
    [DOCTOR_CODES.FEE_PAYER_UNFUNDED]: `the fee payer has under ${FEE_PAYER_FUNDING.minimumSol} ${sol}: send it about ${FEE_PAYER_FUNDING.suggestedSol} ${sol}${faucet ? ` (${faucet})` : ''}; it pays the payment token accounts and channel transactions`,
    [DOCTOR_CODES.FEE_PAYER_RENT]: `the fee payer cannot pay the rent and fees of a new payment channel, so buyers' channel openings are refused: send it about ${FEE_PAYER_FUNDING.suggestedSol} ${sol}${faucet ? ` (${faucet})` : ''}`,
  } satisfies Partial<Record<DoctorResultCode, string>>;
}

// Own keys only, so a crafted code such as "constructor" read from status.json gets no hint. Commands are
// spelled for how this seller was installed.
export const codeHint = (
  code: string,
  environment: HomeEnvironment = process.env,
  network?: SolanaNetwork,
) => {
  const hints: Readonly<Partial<Record<HintedCode, string>>> = {
    ...HINTS,
    ...networkHints(network),
  };
  return commandsFor(
    runMode(environment),
    Object.hasOwn(hints, code)
      ? (hints[code as HintedCode] ?? '')
      : code.startsWith('SELLER_')
        ? SEE_STARTUP
        : '',
  );
};
