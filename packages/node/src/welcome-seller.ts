import { MAINNET, MAINNET_USDC } from '@gyblos/config';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { boundedText } from '@gyblos/core/engine-http';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  FREE_CREDIT,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import type { EngineInput } from '@gyblos/protocol/engine';
import {
  freeCreditCost,
  signFreeCreditMessage,
  type FreeCreditUsePayload,
} from '@gyblos/protocol/free-credit';
import {
  freeExecutionFail as fail,
  welcomeUse,
  type FreeExecutionRequest,
  type FreeExecutionResponse,
} from '@gyblos/protocol/free-execution';
import type {
  InferenceResult,
  InferenceUsage,
} from '@gyblos/protocol/inference';
import { cacheUsageEnabled } from '@gyblos/protocol/pricing-v2';
import type { Signer } from '@gyblos/protocol/signing';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import type { DeclaredEstimate } from './declared-estimate';
import { boundDeclaredUsage, withReads } from './declared-usage';
import type { FreeMeter } from './free-meter';
import { runningUsage, stoppedResult } from './stopped-generation';

const WELCOME_DIAGNOSTICS = {
  component: 'seller-credit',
  operation: 'spend',
  phases: ['reserve', 'report'],
  codes: ['CREDIT_RESERVE_FAILED', 'CREDIT_REPORT_FAILED'],
} as const;
function refused(seller: WelcomeSeller, path: string, error: unknown) {
  const index = path === FREE_CREDIT.reportPath ? 1 : 0;
  const spec = WELCOME_DIAGNOSTICS;
  createDiagnostics({ ...spec, sink: seller.diagnostics })
    .start()
    .report({
      phase: spec.phases[index],
      code: spec.codes[index],
      cause: diagnosticCause(error),
    });
}
const CONFLICT = 409;
const POST_MS = 10000;
const MAX_REPLY_BYTES = 4096;
export interface WelcomeSeller {
  origin: string;
  nodes: readonly { id: string; node: string }[];
  sign: Signer;
  send: typeof fetch;
  diagnostics?: DiagnosticSink;
}

export function configuredWelcome(
  network: string,
  node: string,
  sign: Signer,
  diagnostics: DiagnosticSink,
): WelcomeSeller | undefined {
  if (
    network !== MAINNET ||
    process.env.GYBLOS_WELCOME_CREDIT !== '1' ||
    !WELCOME_NODES.some((row) => row.node === node)
  )
    return;
  return {
    origin: 'https://credits.gyblos.com',
    nodes: WELCOME_NODES,
    sign,
    send: fetch,
    diagnostics,
  };
}

async function sendPost(
  seller: WelcomeSeller,
  path: string,
  body: unknown,
  retry: boolean,
) {
  let response: Response | undefined;
  try {
    response = await seller.send(new URL(path, seller.origin), {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(POST_MS),
    });
    return { response, text: await boundedText(response, MAX_REPLY_BYTES) };
  } catch (error) {
    refused(seller, path, error);
    if ((!response || response.ok) && !retry && path === FREE_CREDIT.reportPath)
      return undefined;
    return fail(FREE_EXECUTION_CODES.UNSUPPORTED);
  }
}

async function post(
  seller: WelcomeSeller,
  path: string,
  body: unknown,
  field: string,
  useId: string,
  expected: number,
  retry = false,
): Promise<void> {
  const reply = await sendPost(seller, path, body, retry);
  if (!reply) return post(seller, path, body, field, useId, expected, true);
  const { response, text } = reply;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    refused(seller, path, error);
    return fail(FREE_EXECUTION_CODES.UNSUPPORTED);
  }
  if (
    retry &&
    path === FREE_CREDIT.reportPath &&
    response.status === CONFLICT &&
    value &&
    typeof value === 'object' &&
    'error' in value &&
    value.error === FREE_CREDIT.alreadyReported
  )
    return;
  if (
    !response.ok ||
    !value ||
    typeof value !== 'object' ||
    !('useId' in value) ||
    value.useId !== useId ||
    Reflect.get(value, field) !== expected
  ) {
    refused(seller, path, undefined);
    return fail(FREE_EXECUTION_CODES.UNSUPPORTED);
  }
}

const received = (result: Pick<InferenceResult, 'text' | 'toolCalls'>) =>
  Boolean(result.text.trim() || result.toolCalls?.length);

export const welcomeAnswer = (result: InferenceResult) =>
  received(result) ||
  (!result.reasoning && result.finishReason === ENGINE_DONE_REASONS.LENGTH);

export const creditUsage = (
  { mode }: Pick<FreeMeter, 'mode'>,
  { credit, input }: FreeExecutionRequest,
  answer: Parameters<typeof boundDeclaredUsage>[1],
) =>
  (credit &&
    mode === CONTROL_METERING_MODES.DECLARED &&
    boundDeclaredUsage(input, answer)) ||
  answer.usage;

async function report(
  seller: WelcomeSeller,
  use: FreeCreditUsePayload,
  { inputTokens, outputTokens, cachedInputTokens }: InferenceUsage = {
    inputTokens: 0,
    outputTokens: 0,
  },
) {
  const data = {
    useId: use.useId,
    seller: use.seller,
    inputTokens,
    outputTokens,
    ...(use.cachedInputUsdMicrosPerMillion !== undefined && {
      cachedInputTokens: cachedInputTokens ?? null,
    }),
  };
  const refund = BigInt(use.maxUsdMicros) - freeCreditCost(use, data);
  if (refund < 0n) return fail(FREE_EXECUTION_CODES.LIMIT);
  const sellerSignature = await signFreeCreditMessage(
    'report',
    data,
    seller.sign,
  );
  await post(
    seller,
    FREE_CREDIT.reportPath,
    { ...data, sellerSignature },
    'refundedUsdMicros',
    use.useId,
    Number(refund),
    false,
  );
}

type Deliver = (text: string) => Promise<void>;
interface WelcomeStream {
  deliver: Deliver;
  meter: FreeMeter;
  estimate?: DeclaredEstimate;
}

export interface WelcomeOutput {
  onText?: EngineInput['onText'];
  onFinalUsage?: (usage: InferenceUsage) => void;
  onRunningUsage?: EngineInput['onRunningUsage'];
}

function capture(stream: WelcomeStream) {
  let text = '';
  let final: InferenceUsage | undefined;
  const running = runningUsage(() => ({ text }));
  const output: WelcomeOutput = {
    async onText(delta) {
      text += delta;
      await stream.deliver(delta);
    },
    onFinalUsage(usage) {
      final = usage;
    },
    onRunningUsage: running.onRunningUsage,
  };
  return {
    output,
    live: stream,
    running,
    get text() {
      return text;
    },
    get final() {
      return final;
    },
  };
}

async function reportCut(
  seller: WelcomeSeller,
  use: FreeCreditUsePayload,
  stream: ReturnType<typeof capture> | undefined,
  inputTokens: number,
  request: FreeExecutionRequest,
) {
  if (!stream?.text) return report(seller, use);
  const { input } = request;
  const { text, final, live, running } = stream;
  const usage = final
    ? creditUsage(live.meter, request, { text, usage: final })
    : stoppedResult(
        live,
        input,
        inputTokens,
        { text },
        running,
        request.quote.offer.prices,
      ).usage;
  if (usage.outputTokens > input.maxTokens)
    return refused(seller, FREE_CREDIT.reportPath, undefined);
  const billedInput = Math.min(usage.inputTokens, inputTokens);
  await report(seller, use, {
    inputTokens: billedInput,
    outputTokens: usage.outputTokens,
    ...withReads(usage.cachedInputTokens, billedInput),
  });
}

async function reserveWelcome(
  seller: WelcomeSeller,
  prices: TokenPricesV2,
  request: FreeExecutionRequest,
  inputTokens: number,
  signal: AbortSignal,
) {
  const { credit, quote } = request;
  const offer = quote.offer;
  if (
    !credit ||
    !seller.nodes.some(
      (row) => row.id === offer.selection.modelId && row.node === offer.nodeId,
    ) ||
    offer.network !== MAINNET ||
    offer.mint !== MAINNET_USDC ||
    offer.prices.inputAtomicPerMtok !== prices.inputAtomicPerMtok ||
    (cacheUsageEnabled(offer) &&
      offer.prices.cachedInputAtomicPerMtok !==
        prices.cachedInputAtomicPerMtok) ||
    offer.prices.outputAtomicPerMtok !== prices.outputAtomicPerMtok
  )
    return fail(FREE_EXECUTION_CODES.UNSUPPORTED);
  const use = welcomeUse(quote, credit.grant);
  if (
    freeCreditCost(use, {
      inputTokens,
      outputTokens: request.input.maxTokens,
    }) > BigInt(use.maxUsdMicros)
  )
    return fail(FREE_EXECUTION_CODES.LIMIT);
  const sellerSignature = await signFreeCreditMessage(
    'reserve',
    use,
    seller.sign,
  );
  signal.throwIfAborted();
  await post(
    seller,
    FREE_CREDIT.reservePath,
    { ...credit, use, sellerSignature },
    'reservedUsdMicros',
    use.useId,
    use.maxUsdMicros,
  );
  return use;
}

const REPORT_MS = POST_MS * 2;
function generationWindow(signal: AbortSignal, remainingMs?: () => number) {
  signal.throwIfAborted();
  if (!remainingMs) return signal;
  const budget = Math.floor(remainingMs() - REPORT_MS);
  if (budget <= 0) return fail(FREE_EXECUTION_CODES.TIMEOUT);
  return AbortSignal.any([signal, AbortSignal.timeout(budget)]);
}

export async function serveWelcome(
  { seller, prices }: { seller: WelcomeSeller; prices: TokenPricesV2 },
  request: FreeExecutionRequest,
  inputTokens: number,
  signal: AbortSignal,
  run: (
    generation: AbortSignal,
    output?: WelcomeOutput,
  ) => Promise<FreeExecutionResponse>,
  stream?: WelcomeStream,
  remainingMs?: () => number,
) {
  const use = await reserveWelcome(
    seller,
    prices,
    request,
    inputTokens,
    signal,
  );
  const progress = stream && capture(stream);
  let response: FreeExecutionResponse;
  let usage: InferenceUsage | undefined;
  try {
    const generation = generationWindow(signal, remainingMs);
    response = await run(generation, progress?.output).catch(
      (error: unknown) => {
        if (!signal.aborted && generation.aborted)
          return fail(FREE_EXECUTION_CODES.TIMEOUT);
        throw error;
      },
    );
    if (
      !stream &&
      (generation.aborted || (remainingMs && remainingMs() <= REPORT_MS))
    )
      return fail(FREE_EXECUTION_CODES.TIMEOUT);
    usage = response.result?.usage;
    if (!usage || freeCreditCost(use, usage) > BigInt(use.maxUsdMicros))
      return fail(FREE_EXECUTION_CODES.LIMIT);
  } catch (error) {
    await reportCut(seller, use, progress, inputTokens, request).catch(
      (failure: unknown) => refused(seller, FREE_CREDIT.reportPath, failure),
    );
    throw error;
  }
  try {
    if (response.result && received(response.result))
      await report(seller, use, usage);
    else await report(seller, use);
  } catch (error) {
    if (!progress?.text) throw error;
    refused(seller, FREE_CREDIT.reportPath, error);
  }
  signal.throwIfAborted();
  return response;
}
