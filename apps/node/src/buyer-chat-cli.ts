// Runs a private buyer and presents its actual startup policy; never retries a sent prompt.
import { stderr, stdin, stdout } from 'node:process';
import type { Readable, Writable } from 'node:stream';
import { parseArgs } from 'node:util';

import { startBuyer } from '@gyblos/buyer/buyer-main';
import {
  chatTurn,
  type ChatTurnOptions,
  type ChatTurnResult,
} from '@gyblos/buyer/chat-cli-turn';
import type { ownedChat } from '@gyblos/buyer/chat-owned';
import {
  CHAT_COMMANDS,
  CHAT_INPUT_BYTES,
  CHAT_TURN_STATUSES,
  FREE_BUYER_CODES,
  isFreeAtomic,
} from '@gyblos/buyer/constants';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { prepareBuyerConversation } from '@gyblos/core/buyer-conversation';
import type { ChatMessage } from '@gyblos/protocol/chat';
import {
  FREE_CHAT_ROLES,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';

import { chatInput } from './buyer-chat-input';
import { CHAT_USAGE, textStream } from './buyer-chat-json';
import { openingProgressLine, SELLER_BUSY_LINE } from './buyer-chat-progress';
import {
  amountText,
  reportRejected,
  reportTurn,
  settleChat,
} from './buyer-chat-report';
import { uncertainMessage, walletExitCode } from './buyer-chat-shortfall';
import {
  interruptedTwice,
  interruptibleTurn,
  stoppedText,
  type StopAnswer,
} from './buyer-chat-stop';
import { turnTimingFor, type TurnTiming } from './buyer-chat-timing';
import { startupFailure } from './buyer-free-main';
import {
  listingFlags,
  listingOptions,
  validListingFlags,
} from './buyer-listing-options';
import { CLI_FAILURE_CODES } from './cli-constants';
import { CHAT_ERRORS } from './cli-failure';
import { jsonFailure, jsonRequested } from './cli-json';
import { EXIT } from './constants';

export interface ChatSessionOptions {
  reasoning?: ReasoningLevel;
  session?: ReturnType<typeof ownedChat>['session'];
  model: string;
  maxTokens: number;
  maxAtomic: string;
  automatic?: boolean;
  network?: SolanaNetwork;
  usdc?: boolean;
  request: typeof fetch;
  stop?: StopAnswer;
  read: () => Promise<string | undefined>;
  write: (text: string) => void;
  document?: (text: string) => void;
  signal?: AbortSignal;
  json?: boolean;
  turn?: (options: ChatTurnOptions) => Promise<ChatTurnResult>;
  timing?: TurnTiming;
}
type ChatStarter = (options: { port: number }) => Promise<{
  chat: {
    reasoning?: ReasoningLevel;
    session?: ChatSessionOptions['session'];
    model: string;
    maxTokens: number;
    maxAtomic: string;
    automatic?: boolean;
    network?: SolanaNetwork;
    usdc?: boolean;
    request: typeof fetch;
    stop?: StopAnswer;
    timing?: TurnTiming;
  };
  close(): Promise<void>;
  inspectAndClose?: PaymentInspector;
}>;
type PaymentInspector = (
  requestDigest: string,
  signal?: AbortSignal,
) => Promise<
  | {
      chargedAtomic: string;
      refundedAtomic: string;
    }
  | undefined
>;
export async function runTerminal(
  start: ChatStarter,
  inputStream: Readable,
  output: Writable,
  signal?: AbortSignal,
  inspect?: PaymentInspector,
  documents?: Writable,
  interrupted?: () => void,
): Promise<number | undefined> {
  if (signal?.aborted) return;
  const controller = new AbortController();
  const input = chatInput(
    inputStream,
    output,
    documents ?? output,
    controller.signal,
  );
  const abort = () => {
    controller.abort();
    input.close();
  };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  input.onInterrupt(interrupted ?? abort);
  let exitCode: number | undefined;
  try {
    exitCode = await runOwnedChat(
      start,
      () => input.read(),
      (text) => {
        output.write(text);
      },
      controller.signal,
      inspect,
      documents && ((text) => void documents.write(text)),
    );
  } finally {
    signal?.removeEventListener('abort', abort);
    input.close();
  }
  return exitCode;
}
export async function runOwnedChat(
  start: ChatStarter,
  read: () => Promise<string | undefined>,
  write: (text: string) => void,
  signal?: AbortSignal,
  inspect?: PaymentInspector,
  document?: (text: string) => void,
): Promise<number | undefined> {
  const host = await start({ port: 0 });
  let digest: string | undefined;
  let observed: Awaited<ReturnType<PaymentInspector>>;
  let attempted = false;
  let exitCode: number | undefined;
  try {
    const outcome = await chatSession({
      ...host.chat,
      read,
      write,
      document,
      signal,
      json: document !== undefined,
    });
    digest = outcome?.requestDigest;
    exitCode = outcome?.exitCode;
  } finally {
    if (digest && host.inspectAndClose) {
      attempted = true;
      try {
        observed = await host.inspectAndClose(digest);
      } catch {
        observed = undefined;
      }
    } else await host.close();
  }
  if (digest && (attempted || inspect)) {
    let payment: Awaited<ReturnType<PaymentInspector>>;
    try {
      payment = attempted ? observed : await inspect?.(digest);
    } catch {
      // The inspection is optional; a failure never changes the payment state.
    }
    if (payment) {
      write(
        `Configured RPC reports finalized charge ${amountText(payment.chargedAtomic, host.chat.usdc)}; refunded ${amountText(payment.refundedAtomic, host.chat.usdc)}.${host.chat.session ? ' The session is closed.' : ''}\n`,
      );
      return exitCode;
    }
    write(
      'Payment is still pending or could not be verified. Reconcile before continuing.\n',
    );
  }
  return exitCode;
}
export interface ChatSessionOutcome {
  requestDigest?: string;
  exitCode?: number;
}
const CONVERSATION_REJECTED =
  '\nQuestion rejected before sending. Conversation is unchanged; use /new if it no longer fits the supported limits.\n';
export async function chatSession(
  options: ChatSessionOptions,
): Promise<ChatSessionOutcome | undefined> {
  let history: ChatMessage[] = [];
  const paid = !isFreeAtomic(options.maxAtomic);
  const mainnet = options.network === SOLANA_NETWORKS.MAINNET;
  const mode = options.automatic
    ? paid
      ? `automatic (free or paid by signed quote${mainnet ? '; mainnet, real USDC' : ''})`
      : 'automatic (free quotes only)'
    : paid
      ? `paid (${mainnet ? 'mainnet, real USDC' : 'devnet'})`
      : 'free';
  options.write(
    `Model: ${options.model}\nMode: ${mode}\n${options.session ? `Session deposit limit: ${amountText(options.session.depositAtomic, options.usdc)}\nMaximum per question: ${amountText(options.maxAtomic, options.usdc)}\nType ${CHAT_COMMANDS.SETTLE} to close all seller channels, or ${CHAT_COMMANDS.EXIT} to leave settlement to the seller.\n` : ''}Type ${CHAT_COMMANDS.NEW} for a new conversation; ${CHAT_COMMANDS.EXIT} to quit. History stays in memory only.\n`,
  );
  while (!options.signal?.aborted) {
    const prompt = await options.read();
    if (prompt === undefined || prompt.trim() === CHAT_COMMANDS.EXIT)
      return undefined;
    if (prompt.trim() === CHAT_COMMANDS.NEW) {
      history = [];
      options.write(
        'New conversation. Payment channels and pending financial state are unchanged.\n',
      );
      continue;
    }
    if (prompt.trim() === CHAT_COMMANDS.SETTLE && options.session) {
      await settleChat(options.session, options.write, options.usdc);
      return;
    }
    const messages = prepareBuyerConversation(
      history,
      prompt,
      CHAT_INPUT_BYTES,
    );
    if (!messages) {
      reportRejected(options, CONVERSATION_REJECTED);
      continue;
    }
    const turn = interruptibleTurn(options.signal, options.stop);
    const input = {
      model: options.model,
      ...(options.reasoning && { reasoning: options.reasoning }),
      maxTokens: options.maxTokens,
      prompt,
      history,
      paid,
      automatic: options.automatic,
      write: options.write,
      signal: turn.signal,
    };
    options.timing?.begin();
    const result = await (
      options.turn ? options.turn(input) : chatTurn(input, options.request)
    ).finally(turn.close);
    if (result.status === CHAT_TURN_STATUSES.REJECTED) {
      reportRejected(options, '\nQuestion rejected before sending.\n');
      continue;
    }
    if (result.status === CHAT_TURN_STATUSES.COMPLETE && result.text)
      history = [
        ...messages,
        { role: FREE_CHAT_ROLES.ASSISTANT, content: result.text },
      ];
    const timing =
      options.timing === undefined
        ? undefined
        : ((await options.timing.next()) ?? null);
    const stopped = turn.stopped() ? stoppedText(result) : undefined;
    reportTurn(result, options, timing, stopped);
    if (result.status === CHAT_TURN_STATUSES.UNCERTAIN && !stopped) {
      if (!options.json) options.write(uncertainMessage(result));
      return {
        requestDigest: paid ? result.requestDigest : undefined,
        exitCode: walletExitCode(result.code),
      };
    }
  }
  return undefined;
}
function parseChatArgs(argv: readonly string[] | undefined) {
  try {
    return parseArgs({
      args: [...(argv ?? [])],
      options: {
        seller: { type: 'string' },
        reasoning: { type: 'string' },
        'no-auto-channel': { type: 'boolean', default: false },
        ...listingFlags,
        json: { type: 'boolean', default: false },
        timing: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
  } catch {
    return undefined;
  }
}

function usageFailure(
  output: { stdout: (text: string) => void },
  json: boolean,
) {
  if (!json) console.error(CHAT_USAGE);
  else
    jsonFailure(
      output,
      CLI_FAILURE_CODES.USAGE,
      'the command line was not understood',
      EXIT.failure,
      { code: CHAT_ERRORS.USAGE, usage: CHAT_USAGE },
    );
  process.exitCode = EXIT.failure;
}

function withTurnTiming(
  host: Awaited<ReturnType<ChatStarter>>,
  timing: TurnTiming | undefined,
): Awaited<ReturnType<ChatStarter>> {
  return timing === undefined
    ? host
    : { ...host, chat: { ...host.chat, timing } };
}

export async function main(
  options?: {
    start?: ChatStarter;
    buyerOptions?: Parameters<typeof startBuyer>[0];
    onStarted?: (
      host: Awaited<ReturnType<ChatStarter>>,
    ) => Awaited<ReturnType<ChatStarter>>;
    input?: Readable;
    output?: Writable;
    progress?: (text: string) => void;
    signal?: AbortSignal;
  },
  argv?: readonly string[],
) {
  const json = jsonRequested(argv ?? []);
  const answers = options?.output ?? stdout;
  const output = { stdout: (text: string) => answers.write(text) };
  const parsed = parseChatArgs(argv);
  const reasoning = Object.values(REASONING_LEVELS).find(
    (level) => level === parsed?.values.reasoning,
  );
  if (
    !parsed ||
    (parsed.values.reasoning !== undefined && !reasoning) ||
    !validListingFlags(parsed.values)
  ) {
    usageFailure(output, json);
    return;
  }
  const errors = options?.progress ? textStream(options.progress) : stderr;
  const progressOutput = (text: string) => errors.write(text);
  const timing = turnTimingFor(parsed.values.timing);
  const buyerOptions: Parameters<typeof startBuyer>[0] = {
    ...options?.buyerOptions,
    onOpeningProgress: (progress) =>
      progressOutput(openingProgressLine(progress)),
    onSellerBusy: () => progressOutput(SELLER_BUSY_LINE),
    ...(parsed.values.seller !== undefined
      ? { pinnedNodeId: parsed.values.seller }
      : {}),
    ...(parsed.values['no-auto-channel'] ? { automaticChannels: false } : {}),
    ...(timing === undefined ? {} : { onRequestTiming: timing.deliver }),
    ...listingOptions(parsed.values, progressOutput),
  };
  const controller = new AbortController();
  const cancel = interruptedTwice(() => controller.abort());
  process.on('SIGINT', cancel);
  try {
    const signal = options?.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    const start: ChatStarter = async ({ port }) => {
      const host = withTurnTiming(
        await (options?.start ?? startBuyer)({ ...buyerOptions, port }),
        timing,
      );
      try {
        const started = options?.onStarted?.(host) ?? host;
        return reasoning
          ? { ...started, chat: { ...started.chat, reasoning } }
          : started;
      } catch (error) {
        await host.close();
        throw error;
      }
    };
    const exitCode = await runTerminal(
      start,
      options?.input ?? stdin,
      json ? errors : answers,
      signal,
      undefined,
      json ? answers : undefined,
      cancel,
    );
    if (exitCode !== undefined) process.exitCode = exitCode;
  } catch (error) {
    const { entry, message, reason } = await startupFailure(error);
    if (json)
      jsonFailure(output, entry, message, EXIT.failure, {
        code: FREE_BUYER_CODES.CONFIG,
        reason,
      });
    else console.error(message);
    process.exitCode = EXIT.failure;
  } finally {
    process.off('SIGINT', cancel);
  }
}
