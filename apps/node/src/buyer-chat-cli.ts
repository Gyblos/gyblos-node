// Runs a private buyer and presents its actual startup policy; never retries a sent prompt.
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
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
  isFreeAtomic,
} from '@gyblos/buyer/constants';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { prepareBuyerConversation } from '@gyblos/core/buyer-conversation';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import type { ChatMessage } from '@gyblos/protocol/chat';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

import {
  shortfallJson,
  uncertainMessage,
  walletExitCode,
  walletShortfallText,
} from './buyer-chat-shortfall';
import { startupMessage } from './buyer-free-main';

export interface ChatSessionOptions {
  session?: ReturnType<typeof ownedChat>['session'];
  model: string;
  maxTokens: number;
  maxAtomic: string;
  automatic?: boolean;
  network?: SolanaNetwork;
  request: typeof fetch;
  read: () => Promise<string | undefined>;
  write: (text: string) => void;
  signal?: AbortSignal;
  json?: boolean;
  turn?: (options: ChatTurnOptions) => Promise<ChatTurnResult>;
}
type ChatStarter = (options: { port: number }) => Promise<{
  chat: {
    session?: ChatSessionOptions['session'];
    model: string;
    maxTokens: number;
    maxAtomic: string;
    automatic?: boolean;
    network?: SolanaNetwork;
    request: typeof fetch;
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
  json?: boolean,
): Promise<number | undefined> {
  if (signal?.aborted) return;
  const controller = new AbortController();
  const input = createInterface({ input: inputStream, output });
  const abort = () => {
    controller.abort();
    input.close();
  };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  input.on('SIGINT', abort);
  let exitCode: number | undefined;
  try {
    exitCode = await runOwnedChat(
      start,
      async () => {
        try {
          return await input.question('\nYou: ', { signal: controller.signal });
        } catch {
          return undefined;
        }
      },
      (text) => {
        output.write(text);
      },
      controller.signal,
      inspect,
      json,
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
  json?: boolean,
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
      signal,
      json,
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
    try {
      const payment = attempted ? observed : await inspect?.(digest);
      if (payment) {
        write(
          `Configured RPC reports finalized charge ${payment.chargedAtomic}; refunded ${payment.refundedAtomic} atomic units.${host.chat.session ? ' The session is closed.' : ''}\n`,
        );
        return exitCode;
      }
    } catch {
      // The inspection is optional; a failure never changes the payment state.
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
    `Model: ${options.model}\nMode: ${mode}\n${options.session ? `Session deposit limit: ${options.session.depositAtomic} atomic units\n${options.session.totalDepositAtomic ? `Total deposit authority: ${options.session.totalDepositAtomic} atomic units\n` : ''}Maximum per question: ${options.maxAtomic} atomic units\nType ${CHAT_COMMANDS.SETTLE} to close ${options.session.totalDepositAtomic ? 'all seller channels' : 'the channel'}, or ${CHAT_COMMANDS.EXIT} to leave settlement to the seller.\n` : ''}Type ${CHAT_COMMANDS.NEW} for a new conversation; ${CHAT_COMMANDS.EXIT} to quit. History stays in memory only.\n`,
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
      await settleChat(options.session, options.write);
      return;
    }
    const messages = prepareBuyerConversation(
      history,
      prompt,
      CHAT_INPUT_BYTES,
    );
    if (!messages) {
      options.write(
        '\nQuestion rejected before sending. Conversation is unchanged; use /new if it no longer fits the supported limits.\n',
      );
      continue;
    }
    const input = {
      model: options.model,
      maxTokens: options.maxTokens,
      prompt,
      history,
      paid,
      automatic: options.automatic,
      write: options.write,
      signal: options.signal,
    };
    const result = await (options.turn
      ? options.turn(input)
      : chatTurn(input, options.request));
    if (result.status === CHAT_TURN_STATUSES.REJECTED) {
      options.write('\nQuestion rejected before sending.\n');
      continue;
    }
    if (result.status === CHAT_TURN_STATUSES.COMPLETE)
      history = [
        ...messages,
        { role: FREE_CHAT_ROLES.ASSISTANT, content: result.text },
      ];
    reportTurn(result, options.write, options.json);
    if (result.status === CHAT_TURN_STATUSES.UNCERTAIN) {
      options.write(uncertainMessage(result.neverSent));
      return {
        requestDigest: paid ? result.requestDigest : undefined,
        exitCode: walletExitCode(result.code),
      };
    }
  }
  return undefined;
}
async function settleChat(
  session: NonNullable<ChatSessionOptions['session']>,
  write: (text: string) => void,
) {
  try {
    const settled = await session.settle?.();
    write(
      settled
        ? `Configured RPC reports finalized charge ${settled.chargedAtomic}; refunded ${settled.refundedAtomic} atomic units.\n`
        : 'Settlement is pending; the original channel is retained.\n',
    );
  } catch {
    write(
      'Settlement could not be verified; the original channel is retained.\n',
    );
  }
}
function reportTurn(
  result: ChatTurnResult,
  write: (text: string) => void,
  json?: boolean,
) {
  write('\n');
  if (json && result.code) {
    write(shortfallJson(result.code, result.neverSent, result.wallet));
    return;
  }
  if (result.code) write(`Error: ${result.code}\n`);
  if (result.wallet) write(walletShortfallText(result.wallet));
  if (result.usage)
    write(
      `Tokens: ${result.usage.input} input, ${result.usage.output} output\n`,
    );
  const continuation = result.payment?.session?.continuation;
  if (continuation)
    write(
      `Continued with a new ${atomicToUsdc(BigInt(continuation.depositAtomic))} USDC channel with ${continuation.sellerNodeId}.\n`,
    );
  if (result.payment) {
    const { verdict, charged } = result.payment;
    write(
      verdict === SESSION_VERDICTS.APPROVED && result.payment.session
        ? `Approved this question: ${result.payment.session.approvedAtomic}; cumulative: ${result.payment.session.cumulativeAtomic} of ${result.payment.session.depositAtomic} atomic units; settlement pending.\n`
        : `Payment: ${verdict}; reported charge: ${charged ?? 'unknown'} atomic units (not confirmed)\n`,
    );
  }
}
function parseChatArgs(argv: readonly string[] | undefined) {
  try {
    return parseArgs({
      args: [...(argv ?? [])],
      options: {
        seller: { type: 'string' },
        'no-auto-channel': { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
  } catch {
    console.error(
      'Usage: gyblos buyer chat [--seller <nodeId>] [--no-auto-channel] [--json]\n',
    );
    process.exitCode = 1;
    return undefined;
  }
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
    signal?: AbortSignal;
  },
  argv?: readonly string[],
) {
  const parsed = parseChatArgs(argv);
  if (!parsed) return;
  const buyerOptions: Parameters<typeof startBuyer>[0] = {
    ...options?.buyerOptions,
    ...(parsed.values.seller !== undefined
      ? { pinnedNodeId: parsed.values.seller }
      : {}),
    ...(parsed.values['no-auto-channel'] ? { automaticChannels: false } : {}),
  };
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  try {
    const signal = options?.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    const start: ChatStarter = async ({ port }) => {
      const host = await (options?.start ?? startBuyer)({
        ...buyerOptions,
        port,
      });
      try {
        return options?.onStarted?.(host) ?? host;
      } catch (error) {
        await host.close();
        throw error;
      }
    };
    const exitCode = await runTerminal(
      start,
      options?.input ?? stdin,
      options?.output ?? stdout,
      signal,
      undefined,
      parsed.values.json,
    );
    if (exitCode !== undefined) process.exitCode = exitCode;
  } catch (error) {
    console.error(startupMessage(error));
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', cancel);
  }
}
