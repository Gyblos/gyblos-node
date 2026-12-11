import { parseArgs } from 'node:util';

import {
  PAID_WITHDRAW_CODES,
  PAID_WITHDRAW_EXIT,
} from '@gyblos/buyer/constants';
import { paidChainFailure } from '@gyblos/buyer/paid-chain';
import { chainForMint } from '@gyblos/config/chain';
import type { HomeEnvironment } from '@gyblos/config/home';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  listBuyerChannels,
  type BuyerChannelClose,
  type BuyerChannelRow,
} from '@gyblos/node/buyer-channels';
import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';
import { buyerChannelWithdraw } from '@gyblos/node/buyer-withdraw-channel';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import {
  createLocalDiagnostics,
  loadLocalDiagnostics,
} from '@gyblos/node/diagnostics-startup';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import { loadRole, roleSigner } from '@gyblos/node/roles';
import type { BatchRecoveryResult } from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { startupMessage } from './buyer-free-main';
import { mainnetQuestion, terminalConfirm } from './buyer-withdraw-paid';
import {
  BUYER_CHANNEL_CLOSE_DIAGNOSTICS,
  BUYER_CHANNEL_CLOSE_DOCS,
  BUYER_CHANNELS_COMMANDS,
  ID_PREFIX_CHARS,
  SECONDS_PER_MINUTE,
} from './constants';

const CLOSE_USAGE = `Usage: gyblos buyer channels ${BUYER_CHANNELS_COMMANDS.CLOSE} <seller id prefix> [--yes]\n`;
const SELLER_ID_PREFIX = /^[0-9a-f]+$/;
export const CHANNELS_UNREADABLE =
  'the payment channels could not be read; try again.\n';
const openingRefusal = (seller: string) =>
  `The channel with seller ${seller} is still opening; nothing was closed. Try again in a minute.\n`;
const uncertainRefusal = (seller: string) =>
  `The channel with seller ${seller} has an uncertain payment; nothing was closed. Reconcile it first with \`gyblos buyer withdraw\`.\n`;

interface CloseHost {
  closeChannel?: (
    nodeId: string,
    signal: AbortSignal,
  ) => Promise<BuyerChannelClose>;
  close(): Promise<void>;
}
export interface CloseDeps {
  environment?: HomeEnvironment;
  now?: () => number;
  out?: (text: string) => void;
  err?: (text: string) => void;
  start?: () => Promise<CloseHost>;
  withdraw?: (channelId: string) => Promise<BatchRecoveryResult | null>;
  wallet?: () => Promise<{ mainnet: boolean; buyer: string }>;
  confirm?: (question: string) => Promise<boolean>;
  diagnostics?: DiagnosticSink;
}
interface Output {
  out(text: string): void;
  err(text: string): void;
}

export const closeExplanation = (withdrawDelaySeconds: number) =>
  `The seller is asked to settle now and your refund arrives right away. If the seller doesn't answer, your wallet closes the channel on chain: the seller has ${Math.ceil(withdrawDelaySeconds / SECONDS_PER_MINUTE)} minutes to claim what you already spent, then the rest comes back to your wallet. This needs a small SOL network fee.\n`;

const usdc = (atomic: string) => atomicToUsdc(BigInt(atomic));

async function startOwnBuyer(): Promise<CloseHost> {
  const { startBuyer } = await import('@gyblos/buyer/buyer-main');
  return startBuyer({ port: 0 });
}

async function buyerWallet(environment: HomeEnvironment) {
  const role = await loadRole(P2P_ROLES.BUYER, environment);
  return {
    mainnet:
      role.role === P2P_ROLES.BUYER &&
      chainForMint(role.mint).network === SOLANA_NETWORKS.MAINNET,
    buyer: role.role === P2P_ROLES.BUYER ? role.buyer : '',
  };
}

async function localDiagnostics<T>(
  environment: HomeEnvironment,
  run: (sink: DiagnosticSink) => Promise<T>,
) {
  const diagnostics = createLocalDiagnostics(
    environment,
    P2P_ROLES.BUYER,
    await loadLocalDiagnostics(environment).catch(() => ({})),
  );
  try {
    return await run(diagnostics.write);
  } finally {
    await diagnostics.close().catch(() => {});
  }
}

function withdrawOne(environment: HomeEnvironment, channelId: string) {
  return localDiagnostics(environment, (sink) =>
    buyerChannelWithdraw({ diagnostics: sink })(
      environment,
      () => roleSigner(P2P_ROLES.BUYER, P2P_ROLES.BUYER, environment),
      channelId,
    ),
  );
}

async function reportStopFailure(deps: CloseDeps) {
  const { component, operation, phase, code } = BUYER_CHANNEL_CLOSE_DIAGNOSTICS;
  const report = async (sink: DiagnosticSink) => {
    createDiagnostics({
      component,
      operation,
      phases: [phase],
      codes: [code],
      sink,
    })
      .start()
      .report({ phase, code });
  };
  try {
    await (deps.diagnostics
      ? report(deps.diagnostics)
      : localDiagnostics(deps.environment ?? process.env, report));
  } catch {
    return;
  }
}

function matching(rows: readonly BuyerChannelRow[], query: string, io: Output) {
  const found = rows.filter((row) => row.sellerNodeId.startsWith(query));
  if (found.length === 1) return found[0];
  io.err(
    found.length === 0
      ? `No payment channel has a seller id starting with ${query}; run \`gyblos buyer channels\` to list them.\n`
      : `More than one payment channel has a seller id starting with ${query}; give more of the seller id.\n`,
  );
  return undefined;
}

function refusedState(row: BuyerChannelRow, seller: string, io: Output) {
  if (row.state === BUYER_CHANNEL_STATES.UNCERTAIN) {
    io.err(uncertainRefusal(seller));
    return PAID_WITHDRAW_EXIT.FAILED;
  }
  if (row.state === BUYER_CHANNEL_STATES.OPENING) {
    io.err(openingRefusal(seller));
    return PAID_WITHDRAW_EXIT.FAILED;
  }
  return undefined;
}

async function cooperative(
  deps: CloseDeps,
  row: BuyerChannelRow,
  seller: string,
  io: Output,
): Promise<BuyerChannelClose | number> {
  let host: CloseHost;
  try {
    host = await (deps.start ?? startOwnBuyer)();
  } catch (error) {
    io.err(
      `${startupMessage(error)}\nNothing was closed. With every buyer stopped, \`gyblos buyer withdraw\` can also close it on chain.\n`,
    );
    return PAID_WITHDRAW_EXIT.FAILED;
  }
  try {
    if (!host.closeChannel) {
      io.err('This buyer has no paid channel settings; nothing was closed.\n');
      return PAID_WITHDRAW_EXIT.FAILED;
    }
    return await host.closeChannel(
      row.sellerNodeId,
      new AbortController().signal,
    );
  } catch (error) {
    const code = error instanceof PaymentSessionError ? error.code : undefined;
    io.err(
      code === SESSION_CODES.BUSY
        ? 'A request is in flight on this buyer; nothing was closed. Try again when it finishes.\n'
        : code === SESSION_CODES.UNVERIFIED
          ? uncertainRefusal(seller)
          : code === SESSION_CODES.OPENING_PENDING
            ? openingRefusal(seller)
            : `The channel with seller ${seller} could not be closed; try again.\n`,
    );
    return PAID_WITHDRAW_EXIT.FAILED;
  } finally {
    await host.close().catch(() => reportStopFailure(deps));
  }
}

async function fallback(
  deps: CloseDeps,
  yes: boolean,
  channelId: string,
  seller: string,
  io: Output,
) {
  io.out(
    `Seller ${seller} did not answer, so the buyer closes the channel on chain itself, as \`gyblos buyer withdraw\` does.\n`,
  );
  let result: BatchRecoveryResult | null;
  try {
    const environment = deps.environment ?? process.env;
    const wallet = await (deps.wallet ?? (() => buyerWallet(environment)))();
    if (
      wallet.mainnet &&
      !yes &&
      !(await (deps.confirm ?? terminalConfirm)(mainnetQuestion(wallet.buyer)))
    ) {
      io.err(PAID_WITHDRAW_CODES.NOT_CONFIRMED + '\n');
      return PAID_WITHDRAW_EXIT.FAILED;
    }
    result = await (
      deps.withdraw ?? ((id: string) => withdrawOne(environment, id))
    )(channelId);
  } catch (error) {
    io.err(paidChainFailure(error, PAID_WITHDRAW_CODES) + '\n');
    return PAID_WITHDRAW_EXIT.FAILED;
  }
  if (result?.settlement) {
    io.out(
      `Returned to the wallet: ${usdc(result.settlement.refundedAtomic)} USDC; the seller received ${usdc(result.settlement.chargedAtomic)} USDC.\n`,
    );
    return undefined;
  }
  if (
    !result ||
    result.failure !== null ||
    result.step === WITHDRAW_STEPS.REFUSED ||
    result.step === WITHDRAW_STEPS.FAILED
  ) {
    io.err(
      (result?.step === WITHDRAW_STEPS.REFUSED
        ? PAID_WITHDRAW_CODES.REFUSED
        : PAID_WITHDRAW_CODES.FAILED) + '\n',
    );
    return PAID_WITHDRAW_EXIT.FAILED;
  }
  if (result.step === WITHDRAW_STEPS.NOTHING) {
    io.out(
      'Nothing was left to withdraw on chain for this channel; run `gyblos buyer channels` to see its state.\n',
    );
    return undefined;
  }
  const wait =
    result.retryAfterSeconds === null
      ? ''
      : ` for about ${Math.ceil(result.retryAfterSeconds / SECONDS_PER_MINUTE)} minutes`;
  io.out(
    `Close requested on chain. The seller can still claim what was spent${wait}; then the rest of the deposit comes back to the wallet automatically while the buyer runs (\`gyblos buyer start\` or the desktop app).\n`,
  );
  return PAID_WITHDRAW_EXIT.AGAIN;
}

function parseClose(argv: readonly string[]) {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      options: { yes: { type: 'boolean', default: false } },
      allowPositionals: true,
    });
    const query = positionals[0]?.toLowerCase();
    return positionals.length === 1 && query && SELLER_ID_PREFIX.test(query)
      ? { query, yes: values.yes === true }
      : undefined;
  } catch {
    return undefined;
  }
}

export async function closeMain(
  argv: readonly string[],
  deps: CloseDeps = {},
): Promise<number | undefined> {
  const io: Output = {
    out: deps.out ?? ((text: string) => process.stdout.write(text)),
    err: deps.err ?? ((text: string) => process.stderr.write(text)),
  };
  const parsed = parseClose(argv);
  if (!parsed) {
    io.err(CLOSE_USAGE);
    return PAID_WITHDRAW_EXIT.FAILED;
  }
  let rows: BuyerChannelRow[];
  try {
    rows = await listBuyerChannels(
      deps.environment ?? process.env,
      (deps.now ?? Date.now)(),
    );
  } catch {
    io.err(CHANNELS_UNREADABLE);
    return PAID_WITHDRAW_EXIT.FAILED;
  }
  const row = matching(rows, parsed.query, io);
  if (!row) return PAID_WITHDRAW_EXIT.FAILED;
  const seller = row.sellerNodeId.slice(0, ID_PREFIX_CHARS);
  const refused = refusedState(row, seller, io);
  if (refused !== undefined) return refused;
  if (row.state === BUYER_CHANNEL_STATES.CLOSED) {
    io.out(
      `The channel with seller ${seller} is already closed; ${usdc(row.returnsAtomic ?? '0')} USDC returned to the wallet.\n`,
    );
    return undefined;
  }
  io.out(closeExplanation(row.withdrawDelaySeconds));
  const code = await closeRow(deps, parsed.yes, row, seller, io);
  io.out(`Details: ${BUYER_CHANNEL_CLOSE_DOCS}\n`);
  return code;
}

async function closeRow(
  deps: CloseDeps,
  yes: boolean,
  row: BuyerChannelRow,
  seller: string,
  io: Output,
) {
  const closed = await cooperative(deps, row, seller, io);
  if (typeof closed === 'number') return closed;
  if (!closed.settlement)
    return fallback(deps, yes, closed.channelId, seller, io);
  io.out(
    `Closed the channel with seller ${seller}.\nSpent: ${usdc(closed.settlement.chargedAtomic)} USDC (paid to the seller)\nReturned to the wallet: ${usdc(closed.settlement.refundedAtomic)} USDC (final on chain)\n`,
  );
  return undefined;
}
