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
import {
  mainnetQuestion,
  terminalConfirm,
  withdrawEntry,
} from './buyer-withdraw-paid';
import { CHANNEL_CLOSE_ERRORS, withdrawCode } from './cli-failure';
import { jsonFailure, jsonRequested, jsonSuccess } from './cli-json';
import {
  BUYER_CHANNEL_CLOSE_DIAGNOSTICS,
  BUYER_CHANNEL_CLOSE_DOCS,
  BUYER_CHANNELS_COMMANDS,
  ID_PREFIX_CHARS,
  SECONDS_PER_MINUTE,
} from './constants';

const CLOSE_USAGE = `Usage: gyblos buyer channels ${BUYER_CHANNELS_COMMANDS.CLOSE} <seller id prefix> [--yes] [--json]\n`;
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

interface CloseReport {
  seller?: string;
  outcome?: string;
  settlement?: { chargedAtomic: string; refundedAtomic: string };
  returnsAtomic?: string;
  retryAfterSeconds?: number | null;
}

type CloseFail = (code: string, message: string, exit?: number) => number;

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

function refusedState(row: BuyerChannelRow, seller: string, fail: CloseFail) {
  if (row.state === BUYER_CHANNEL_STATES.UNCERTAIN)
    return fail(CHANNEL_CLOSE_ERRORS.UNCERTAIN, uncertainRefusal(seller));
  if (row.state === BUYER_CHANNEL_STATES.OPENING)
    return fail(CHANNEL_CLOSE_ERRORS.OPENING, openingRefusal(seller));
  return undefined;
}

async function cooperative(
  deps: CloseDeps,
  row: BuyerChannelRow,
  seller: string,
  fail: CloseFail,
): Promise<BuyerChannelClose | number> {
  let host: CloseHost;
  try {
    host = await (deps.start ?? startOwnBuyer)();
  } catch (error) {
    return fail(
      CHANNEL_CLOSE_ERRORS.START,
      `${startupMessage(error)}\nNothing was closed. With every buyer stopped, \`gyblos buyer withdraw\` can also close it on chain.\n`,
    );
  }
  try {
    if (!host.closeChannel)
      return fail(
        CHANNEL_CLOSE_ERRORS.UNSUPPORTED,
        'This buyer has no paid channel settings; nothing was closed.\n',
      );
    return await host.closeChannel(
      row.sellerNodeId,
      new AbortController().signal,
    );
  } catch (error) {
    const code = error instanceof PaymentSessionError ? error.code : undefined;
    return fail(
      code === SESSION_CODES.BUSY
        ? code
        : code === SESSION_CODES.UNVERIFIED
          ? CHANNEL_CLOSE_ERRORS.UNCERTAIN
          : code === SESSION_CODES.OPENING_PENDING
            ? CHANNEL_CLOSE_ERRORS.OPENING
            : CHANNEL_CLOSE_ERRORS.FAILED,
      code === SESSION_CODES.BUSY
        ? 'A request is in flight on this buyer; nothing was closed. Try again when it finishes.\n'
        : code === SESSION_CODES.UNVERIFIED
          ? uncertainRefusal(seller)
          : code === SESSION_CODES.OPENING_PENDING
            ? openingRefusal(seller)
            : `The channel with seller ${seller} could not be closed; try again.\n`,
    );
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
  fail: CloseFail,
  report: CloseReport,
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
    )
      return fail(
        withdrawCode(PAID_WITHDRAW_CODES.NOT_CONFIRMED),
        PAID_WITHDRAW_CODES.NOT_CONFIRMED + '\n',
      );
    result = await (
      deps.withdraw ?? ((id: string) => withdrawOne(environment, id))
    )(channelId);
  } catch (error) {
    const message = paidChainFailure(error, PAID_WITHDRAW_CODES);
    return fail(withdrawCode(message), message + '\n');
  }
  if (result?.settlement) {
    report.outcome = 'settled';
    report.settlement = {
      chargedAtomic: result.settlement.chargedAtomic,
      refundedAtomic: result.settlement.refundedAtomic,
    };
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
    const message =
      result?.step === WITHDRAW_STEPS.REFUSED
        ? PAID_WITHDRAW_CODES.REFUSED
        : PAID_WITHDRAW_CODES.FAILED;
    return fail(withdrawCode(message), message + '\n');
  }
  if (result.step === WITHDRAW_STEPS.NOTHING) {
    report.outcome = 'nothing';
    io.out(
      'Nothing was left to withdraw on chain for this channel; run `gyblos buyer channels` to see its state.\n',
    );
    return undefined;
  }
  const wait =
    result.retryAfterSeconds === null
      ? ''
      : ` for about ${Math.ceil(result.retryAfterSeconds / SECONDS_PER_MINUTE)} minutes`;
  report.outcome = 'on-chain';
  report.retryAfterSeconds = result.retryAfterSeconds;
  io.out(
    `Close requested on chain. The seller can still claim what was spent${wait}; then the rest of the deposit comes back to the wallet automatically while the buyer runs (\`gyblos buyer start\` or the desktop app).\n`,
  );
  return PAID_WITHDRAW_EXIT.AGAIN;
}

function parseClose(argv: readonly string[]) {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      options: {
        yes: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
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
  const json = jsonRequested(argv);
  const report: CloseReport = {};
  const write = deps.out ?? ((text: string) => process.stdout.write(text));
  const warn = deps.err ?? ((text: string) => process.stderr.write(text));
  const io: Output = json
    ? { out: () => undefined, err: () => undefined }
    : { out: write, err: warn };
  const output = { stdout: write };
  let failed = false;
  const fail: CloseFail = (code, message, exit = PAID_WITHDRAW_EXIT.FAILED) => {
    failed = true;
    if (json) {
      jsonFailure(output, withdrawEntry(code), message.trim(), exit, {
        code,
        seller: report.seller ?? null,
      });
      return exit;
    }
    io.err(message);
    return exit;
  };
  const succeed = (exit: number | undefined) => {
    if (!json) return exit;
    jsonSuccess(output, {
      command: 'close',
      seller: report.seller ?? null,
      outcome: report.outcome ?? null,
      settlement: report.settlement ?? null,
      returnsAtomic: report.returnsAtomic ?? null,
      retryAfterSeconds: report.retryAfterSeconds ?? null,
    });
    return exit;
  };
  const parsed = parseClose(argv);
  if (!parsed) return fail(CHANNEL_CLOSE_ERRORS.USAGE, CLOSE_USAGE);
  let rows: BuyerChannelRow[];
  try {
    rows = await listBuyerChannels(
      deps.environment ?? process.env,
      (deps.now ?? Date.now)(),
    );
  } catch {
    return fail(CHANNEL_CLOSE_ERRORS.UNREADABLE, CHANNELS_UNREADABLE);
  }
  const found = rows.filter((row) => row.sellerNodeId.startsWith(parsed.query));
  if (found.length !== 1)
    return fail(
      found.length === 0
        ? CHANNEL_CLOSE_ERRORS.NO_MATCH
        : CHANNEL_CLOSE_ERRORS.AMBIGUOUS,
      found.length === 0
        ? `No payment channel has a seller id starting with ${parsed.query}; run \`gyblos buyer channels\` to list them.\n`
        : `More than one payment channel has a seller id starting with ${parsed.query}; give more of the seller id.\n`,
    );
  const row = found[0]!;
  const seller = row.sellerNodeId.slice(0, ID_PREFIX_CHARS);
  report.seller = seller;
  const refused = refusedState(row, seller, fail);
  if (refused !== undefined) return refused;
  if (row.state === BUYER_CHANNEL_STATES.CLOSED) {
    report.outcome = 'closed';
    report.returnsAtomic = row.returnsAtomic ?? '0';
    io.out(
      `The channel with seller ${seller} is already closed; ${usdc(row.returnsAtomic ?? '0')} USDC returned to the wallet.\n`,
    );
    return succeed(undefined);
  }
  io.out(closeExplanation(row.withdrawDelaySeconds));
  const code = await closeRow(deps, parsed.yes, row, seller, io, fail, report);
  io.out(`Details: ${BUYER_CHANNEL_CLOSE_DOCS}\n`);
  return failed ? code : succeed(code);
}

async function closeRow(
  deps: CloseDeps,
  yes: boolean,
  row: BuyerChannelRow,
  seller: string,
  io: Output,
  fail: CloseFail,
  report: CloseReport,
) {
  const closed = await cooperative(deps, row, seller, fail);
  if (typeof closed === 'number') return closed;
  if (!closed.settlement)
    return fallback(deps, yes, closed.channelId, seller, io, fail, report);
  report.outcome = 'settled';
  report.settlement = {
    chargedAtomic: closed.settlement.chargedAtomic,
    refundedAtomic: closed.settlement.refundedAtomic,
  };
  io.out(
    `Closed the channel with seller ${seller}.\nSpent: ${usdc(closed.settlement.chargedAtomic)} USDC (paid to the seller)\nReturned to the wallet: ${usdc(closed.settlement.refundedAtomic)} USDC (final on chain)\n`,
  );
  return undefined;
}
