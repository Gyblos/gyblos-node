// Guided terminal entry for shared buyer initialization; no discovery query, inference or payment.
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';

import {
  BUYER_HELP_FLAGS,
  BUYER_INIT_FLAGS,
} from '@gyblos/buyer/command-constants';
import { BUYER_INIT_INPUT } from '@gyblos/buyer/constants';
import { FREE_OUTPUT_TOKENS } from '@gyblos/config';
import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { solanaChain } from '@gyblos/config/chain';
import { MILLISECONDS_PER_MINUTE } from '@gyblos/config/constants';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { MAINNET_PILOT_MAX_USDC_ATOMIC } from '@gyblos/core/constants';
import {
  buildBuyerInit,
  buyerInitDefaults,
  BuyerInitError,
  buyerInitFields,
  buyerInitModelNeedsConfirmation,
  buyerInitQuantization,
  checkBuyerHome,
  checkBuyerRpc,
  initializeBuyer,
  validateBuyerInitField,
  type BuyerInitAnswers,
} from '@gyblos/node/buyer-init';
import {
  BUYER_INIT_CODES,
  BUYER_INIT_FIELDS,
  BUYER_INIT_MODES,
  type BuyerInitField,
  type BuyerInitMode,
} from '@gyblos/node/buyer-init-constants';
import type { GenesisReader } from '@gyblos/node/chain-payments';
import { atomicToUsdc } from '@gyblos/node/node-config';
import { setupRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { failureEntry } from './cli-failure';
import { jsonArguments, jsonFailure, jsonSuccess } from './cli-json';
import { EXIT } from './constants';

export interface BuyerInitTerminal {
  preflight(): Promise<{ path: string; exists: boolean }>;
  read(question: string): Promise<string | undefined>;
  write(text: string): void;
  initialize(input: BuyerInitAnswers): Promise<unknown>;
}
const FIELDS: readonly {
  key: BuyerInitField;
  label: string;
  hint: string;
  clearable?: boolean;
}[] = [
  {
    key: BUYER_INIT_FIELDS.SELLER_NODE_ID,
    label: 'Seller NodeId (Enter for any registered seller)',
    hint: 'Press Enter to use any seller registered in the index, or paste exactly 64 lowercase hexadecimal characters from a source you trust.',
  },
  {
    key: BUYER_INIT_FIELDS.SELLER_OWNER,
    label: 'Seller owner wallet (verified against 8004 at runtime)',
    hint: 'Use the seller owner’s valid Solana address from the same trusted source as the NodeId.',
  },
  {
    key: BUYER_INIT_FIELDS.MODEL_ID,
    label: 'Model ID (exact catalog value)',
    hint: 'Use a nonempty bounded model name without control characters.',
  },
  {
    key: BUYER_INIT_FIELDS.VARIANT,
    label: 'Variant',
    clearable: true,
    hint: 'Use the exact bounded catalog variant. Enter keeps the displayed value.',
  },
  {
    key: BUYER_INIT_FIELDS.QUANTIZATION,
    label: 'Quantization',
    clearable: true,
    hint: 'Use the exact bounded catalog quantization. Enter keeps the displayed value.',
  },
  {
    key: BUYER_INIT_FIELDS.MAX_TOKENS,
    label: 'Maximum output tokens',
    hint: `Use a whole number from 1 to ${FREE_OUTPUT_TOKENS.max}, without leading zeros. Sellers refuse more than their own limit, ${FREE_OUTPUT_TOKENS.default} by default.`,
  },
  {
    key: BUYER_INIT_FIELDS.MAX_USDC,
    label: 'Maximum spend per request in USDC (ceiling, not a payment mode)',
    hint: `Use a nonnegative USDC amount up to the ${atomicToUsdc(BigInt(BUYER_SESSION_DEFAULT_POLICY.depositAtomic))} USDC channel deposit, with micro-USDC precision; no leading zeros or exponents. Trailing fractional zeros are allowed.`,
  },
  {
    key: BUYER_INIT_FIELDS.INPUT_PRICE,
    label: 'Maximum input price in USDC per million tokens',
    hint: 'Use a bounded nonnegative USDC price with micro-USDC precision; no leading zeros or exponents. Trailing fractional zeros are allowed.',
  },
  {
    key: BUYER_INIT_FIELDS.OUTPUT_PRICE,
    label: 'Maximum output price in USDC per million tokens',
    hint: 'Use a bounded nonnegative USDC price with micro-USDC precision; no leading zeros or exponents. Trailing fractional zeros are allowed.',
  },
  {
    key: BUYER_INIT_FIELDS.DISCOVERY_URL,
    label: 'Discovery index URL (availability only)',
    hint: 'Use HTTPS, or loopback HTTP, without credentials, query or fragment.',
  },
  {
    key: BUYER_INIT_FIELDS.RELAY_URL,
    label: 'Configured seller relay URL',
    hint: 'Use a relay already allowed by GYBLOS_RELAYS; the relay allowlist remains enforced.',
  },
  {
    key: BUYER_INIT_FIELDS.RPC_URL,
    label: '8004 registry RPC URL',
    hint: 'Use HTTPS, or loopback HTTP, without credentials, query or fragment.',
  },
];
async function readField(
  terminal: BuyerInitTerminal,
  field: (typeof FIELDS)[number],
  previous: string,
) {
  for (;;) {
    const shown =
      previous || (field.clearable ? BUYER_INIT_INPUT.EMPTY_LABEL : '');
    const clear =
      field.clearable && previous
        ? ` (${BUYER_INIT_INPUT.CLEAR} to clear)`
        : '';
    const value = await terminal.read(
      `${field.label}${shown ? ` [${shown}]` : ''}${clear}: `,
    );
    if (value === undefined) return undefined;
    const candidate =
      field.clearable && value.trim() === BUYER_INIT_INPUT.CLEAR
        ? ''
        : field.key === BUYER_INIT_FIELDS.MODEL_ID && value.trim()
          ? value
          : value.trim() || previous;
    try {
      const checked = validateBuyerInitField(field.key, candidate);
      if (
        field.key === BUYER_INIT_FIELDS.MODEL_ID &&
        buyerInitModelNeedsConfirmation(checked)
      ) {
        terminal.write(
          'This model ID looks unusual. Custom names are allowed and kept exactly; availability is checked when requesting a quote.\n',
        );
        const confirmation = await terminal.read(
          'Keep this model ID exactly as entered? [y/N]: ',
        );
        if (confirmation === undefined) return undefined;
        if (!isConfirmation(confirmation)) continue;
      }
      return checked;
    } catch (error) {
      if (!(error instanceof BuyerInitError)) throw error;
      terminal.write(`Invalid ${field.label}. ${field.hint}\n`);
    }
  }
}
function isConfirmation(value: string | undefined) {
  return (
    value !== undefined && ['y', 'yes'].includes(value.trim().toLowerCase())
  );
}
export async function runBuyerInit(
  terminal: BuyerInitTerminal,
  mode: BuyerInitMode = BUYER_INIT_MODES.SHORT,
  network: SolanaNetwork = SOLANA_NETWORKS.MAINNET,
): Promise<void> {
  const fields = buyerInitFields(mode);
  const preflight = await terminal.preflight();
  if (preflight.exists) {
    terminal.write(
      `Buyer settings already exist at ${JSON.stringify(preflight.path)}. Edit the buyer config.toml to reconfigure (an older selection.json alone is converted on first start); keep the buyer home, keys and journals. A separate GYBLOS_HOME creates a separate identity.\n`,
    );
    throw new BuyerInitError(BUYER_INIT_CODES.EXISTS);
  }
  terminal.write(
    `Configure a ${network} buyer. Nothing is sent to a seller or chain.\n${network === SOLANA_NETWORKS.MAINNET ? `Mainnet pays in real USDC; each payment channel holds at most ${atomicToUsdc(BigInt(MAINNET_PILOT_MAX_USDC_ATOMIC))} USDC.\n` : ''}Leave the seller empty to use any seller registered in the index (free answers), or name one seller you trust.\nDefaults accept free quotes only.\nPress Enter to accept the value in brackets. Use --advanced to configure the model, limits, or endpoints.\n`,
  );
  const answers = buyerInitDefaults(network);
  for (const field of FIELDS.filter((field) => fields.includes(field.key))) {
    // Without a NodeId the buyer uses any registered seller, so there is no owner to ask for.
    if (field.key === BUYER_INIT_FIELDS.SELLER_OWNER && !answers.sellerNodeId)
      continue;
    let value = await readField(terminal, field, answers[field.key]);
    while (
      value === '' &&
      field.key === BUYER_INIT_FIELDS.SELLER_OWNER &&
      answers.sellerNodeId
    ) {
      terminal.write(`Invalid ${field.label}. ${field.hint}\n`);
      value = await readField(terminal, field, answers[field.key]);
    }
    if (value === undefined) {
      terminal.write('Cancelled. No initialization requested.\n');
      return;
    }
    answers[field.key] = value;
    if (field.key === BUYER_INIT_FIELDS.MODEL_ID)
      answers.quantization = buyerInitQuantization(value);
  }
  const plan = buildBuyerInit(answers, network);
  terminal.write(
    `\nModel: ${plan.request.selection.modelId}; reasoning: ${plan.request.reasoning}.\nVariant: ${answers.variant || `[${BUYER_INIT_INPUT.EMPTY_LABEL}]`}; Quantization: ${answers.quantization || `[${BUYER_INIT_INPUT.EMPTY_LABEL}]`}.\nMaximum output tokens: ${answers.maxTokens}.\nBudget ceiling: ${answers.maxUsdc} USDC per request. Prices: ${answers.inputUsdcPerMtok} input / ${answers.outputUsdcPerMtok} output USDC per million tokens.\nChannel deposit: ${atomicToUsdc(BigInt(plan.session.depositAtomic))} USDC. Channel lifetime: ${plan.session.lifetimeMs / MILLISECONDS_PER_MINUTE} minutes.\nSellers: ${plan.sellers.length ? plan.sellers[0]!.nodeId : plan.discovery.paidAuto ? 'Auto: registered sellers within the displayed price and spending limits' : 'any seller registered in the index, free answers only'}.\nFree signed quotes cause no payment transactions, including with a positive ceiling.\n8004 identity verification remains enabled. Existing settings will be refused.\n`,
  );
  const confirmation = await terminal.read(
    'Save these settings and prepare the local buyer identity? [y/N]: ',
  );
  if (!isConfirmation(confirmation)) {
    terminal.write('Cancelled. No initialization requested.\n');
    return;
  }
  await terminal.initialize(answers);
  terminal.write(
    `Buyer settings saved privately. Start with: gyblos buyer chat\nUse GYBLOS_RELAYS if your seller uses another approved relay.\nPositive-price execution also needs its existing funded ${network} wallet and verified tokenizer; this command prepares neither funds nor downloads.\n`,
  );
}
const INITIALIZATION_HINTS: Readonly<Record<BuyerInitError['code'], string>> = {
  [BUYER_INIT_CODES.INVALID]:
    'Review the form values; see docs/buyer-init.md. Existing state was preserved.',
  [BUYER_INIT_CODES.EXISTS]:
    'Existing settings were preserved. Edit the buyer config.toml to reconfigure; keep the buyer home, keys and journals.',
  [BUYER_INIT_CODES.UNAVAILABLE]:
    'Check private paths and whether another initialization is running. If the existing role uses another mint, use a separate GYBLOS_HOME; keep the old home for recovery. See docs/buyer-init.md.',
  [BUYER_INIT_CODES.NETWORK_CHANGE]:
    "This buyer home was set up on another network (its role.json uses that network's USDC mint). Run this command with --network set to that network, or use a separate GYBLOS_HOME. Nothing was saved.",
  [BUYER_INIT_CODES.NETWORK]:
    'The buyer RPC in role.json (GYBLOS_RPC_URL when the role was created) must answer and serve the network chosen with --network. The buyer settings were not saved; point rpcUrl in role.json at an RPC of that network, or use a separate GYBLOS_HOME. See docs/buyer-init.md.',
};
export function buyerInitMessage(error: unknown) {
  if (!(error instanceof BuyerInitError))
    return 'Buyer initialization failed. Existing state was preserved.';
  const field = FIELDS.find((item) => item.key === error.field);
  const hint = field
    ? `${field.label}: ${field.hint}`
    : INITIALIZATION_HINTS[error.code];
  return `${error.code}: ${hint}`;
}
export function terminalInitialize(
  network: SolanaNetwork,
  signal?: AbortSignal,
  genesis: GenesisReader = async (url) =>
    (await import('@gyblos/node/chain-payments')).readGenesis(url),
) {
  return (answers: BuyerInitAnswers) =>
    initializeBuyer(answers, {
      environment: process.env,
      network,
      signal,
      genesis,
      prepareRole: () =>
        setupRole({
          role: P2P_ROLES.BUYER,
          mint: solanaChain(network).usdc,
          checkRpc: (rpcUrl) => checkBuyerRpc(rpcUrl, network, genesis),
        }),
    });
}
function initNetwork(args: readonly string[]) {
  const rest: string[] = [];
  let network: SolanaNetwork = SOLANA_NETWORKS.MAINNET;
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== BUYER_INIT_FLAGS.NETWORK) {
      rest.push(args[index]!);
      continue;
    }
    const value = Object.values(SOLANA_NETWORKS).find(
      (name) => name === args[index + 1],
    );
    if (!value) return undefined;
    network = value;
    index++;
  }
  const flags = [BUYER_INIT_FLAGS.ADVANCED, ...BUYER_HELP_FLAGS];
  return rest.every((flag) => flags.includes(flag)) ? network : undefined;
}
const USAGE =
  'Usage: gyblos buyer init [--advanced] [--network mainnet|devnet] [--json] [--help]';
const BUYER_INIT_HELP =
  'Usage: gyblos buyer init [--advanced] [--network mainnet|devnet] [--json]\nDefault: Seller NodeId, owner wallet, then confirm free defaults.\n--advanced: configure the exact model, limits and endpoints.\n--network: the Solana network this buyer home pays on, mainnet by default; devnet tests without real funds. A home stays on one network.\n--json: save the default answers and write one result document; nothing is asked.\nInteractive setup. Existing buyer settings are never overwritten.\n';

export interface BuyerInitHost {
  preflight(): Promise<{ path: string; exists: boolean }>;
  initialize(input: BuyerInitAnswers): Promise<unknown>;
}

export async function buyerInitCommand(
  network: SolanaNetwork,
  host: BuyerInitHost,
  output: { stdout: (text: string) => void },
) {
  try {
    const preflight = await host.preflight();
    if (preflight.exists) throw new BuyerInitError(BUYER_INIT_CODES.EXISTS);
    const answers = buyerInitDefaults(network);
    const plan = buildBuyerInit(answers, network);
    await host.initialize(answers);
    return jsonSuccess(output, {
      path: preflight.path,
      network,
      model: plan.request.selection.modelId,
      sellers: plan.sellers.map((seller) => seller.nodeId),
      discovery: { paidAuto: plan.discovery.paidAuto === true },
      channel: {
        depositAtomic: plan.session.depositAtomic,
        lifetimeMs: plan.session.lifetimeMs,
      },
    });
  } catch (error) {
    const code = error instanceof BuyerInitError ? error.code : undefined;
    return jsonFailure(
      output,
      failureEntry(code ?? ''),
      buyerInitMessage(error),
      EXIT.failure,
      { code: code ?? null },
    );
  }
}

export async function main(args: string[]) {
  const { json, args: words } = jsonArguments(args);
  const output = { stdout: (text: string) => stdout.write(text) };
  const network = initNetwork(words);
  if (!network) {
    if (json)
      return jsonFailure(
        output,
        failureEntry(BUYER_INIT_CODES.INVALID),
        `${BUYER_INIT_CODES.INVALID}: ${USAGE}`,
        EXIT.failure,
        { code: BUYER_INIT_CODES.INVALID },
      );
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  if (BUYER_HELP_FLAGS.some((flag) => words.includes(flag))) {
    if (json) {
      process.exitCode = jsonSuccess(output, { usage: BUYER_INIT_HELP });
      return;
    }
    stdout.write(BUYER_INIT_HELP);
    return;
  }
  if (json) {
    process.exitCode = await buyerInitCommand(
      network,
      {
        preflight: () => checkBuyerHome(process.env, network),
        initialize: terminalInitialize(network),
      },
      output,
    );
    return;
  }
  if (!stdin.isTTY) {
    console.error(
      'gyblos buyer init needs an interactive terminal. No settings were changed.',
    );
    process.exitCode = 1;
    return;
  }
  const controller = new AbortController();
  const input = createInterface({ input: stdin, output: stdout });
  input.on('SIGINT', () => controller.abort());
  try {
    await runBuyerInit(
      {
        preflight: () => checkBuyerHome(process.env, network),
        read: async (question) => {
          try {
            return await input.question(question, {
              signal: controller.signal,
            });
          } catch {
            return undefined;
          }
        },
        write: (text) => {
          stdout.write(text);
        },
        initialize: terminalInitialize(network, controller.signal),
      },
      words.includes(BUYER_INIT_FLAGS.ADVANCED)
        ? BUYER_INIT_MODES.ADVANCED
        : BUYER_INIT_MODES.SHORT,
      network,
    );
  } catch (error) {
    console.error(buyerInitMessage(error));
    process.exitCode = 1;
  } finally {
    input.close();
  }
}
