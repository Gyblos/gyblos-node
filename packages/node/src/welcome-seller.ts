import { MAINNET, MAINNET_USDC } from '@gyblos/config';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { boundedText } from '@gyblos/core/engine-http';
import {
  CONTROL_METERING_MODES,
  FREE_CREDIT,
  FREE_EXECUTION_CODES,
  V2_PRICING,
} from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import type { EngineInput } from '@gyblos/protocol/engine';
import {
  signFreeCreditMessage,
  type FreeCreditUsePayload,
} from '@gyblos/protocol/free-credit';
import {
  freeExecutionFail as fail,
  welcomeUse,
  type FreeExecutionRequest,
  type FreeExecutionResponse,
} from '@gyblos/protocol/free-execution';
import type { InferenceUsage } from '@gyblos/protocol/inference';
import type { Signer } from '@gyblos/protocol/signing';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import type { FreeMeter } from './free-meter';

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

function cost(use: FreeCreditUsePayload, input: number, output: number) {
  const scale = BigInt(V2_PRICING.tokensPerUnit);
  return (
    (BigInt(input) * BigInt(use.inputUsdMicrosPerMillion) +
      BigInt(output) * BigInt(use.outputUsdMicrosPerMillion) +
      scale -
      1n) /
    scale
  );
}

async function report(
  seller: WelcomeSeller,
  use: FreeCreditUsePayload,
  inputTokens: number,
  outputTokens: number,
) {
  const data = {
    useId: use.useId,
    seller: use.seller,
    inputTokens,
    outputTokens,
  };
  const refund =
    BigInt(use.maxUsdMicros) - cost(use, inputTokens, outputTokens);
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
}

export type WelcomeOutput = Pick<EngineInput, 'onText' | 'onFinalUsage'>;

function capture(stream: WelcomeStream) {
  let text = '';
  let final: InferenceUsage | undefined;
  const output: WelcomeOutput = {
    async onText(delta) {
      text += delta;
      await stream.deliver(delta);
    },
    onFinalUsage(usage) {
      final = usage;
    },
  };
  return {
    output,
    meter: stream.meter,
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
  disconnected: boolean,
) {
  if (!stream || (!stream.text && !disconnected))
    return report(seller, use, 0, 0);
  const { text, final, meter } = stream;
  const { maxTokens } = request.input;
  if (meter.mode === CONTROL_METERING_MODES.DECLARED) {
    if (
      !final ||
      !Number.isSafeInteger(final.inputTokens) ||
      final.inputTokens < 1 ||
      !Number.isSafeInteger(final.outputTokens) ||
      final.outputTokens < meter.streamed(text) ||
      final.outputTokens > maxTokens ||
      final.inputTokens + final.outputTokens >
        request.quote.offer.model.contextTokens
    )
      return refused(seller, FREE_CREDIT.reportPath, undefined);
    return report(seller, use, final.inputTokens, final.outputTokens);
  }
  const output = text ? stream.meter.streamed(text) : 0;
  if (
    !Number.isSafeInteger(output) ||
    output < (text ? 1 : 0) ||
    output > maxTokens
  )
    return refused(seller, FREE_CREDIT.reportPath, undefined);
  await report(seller, use, inputTokens, output);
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
    offer.prices.outputAtomicPerMtok !== prices.outputAtomicPerMtok
  )
    return fail(FREE_EXECUTION_CODES.UNSUPPORTED);
  const use = welcomeUse(quote, credit.grant);
  if (
    cost(use, inputTokens, request.input.maxTokens) > BigInt(use.maxUsdMicros)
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
  let started = false;
  const progress = stream && capture(stream);
  let response: FreeExecutionResponse;
  try {
    const generation = generationWindow(signal, remainingMs);
    const pending = run(generation, progress?.output);
    started = true;
    response = await pending.catch((error: unknown) => {
      if (!signal.aborted && generation.aborted)
        return fail(FREE_EXECUTION_CODES.TIMEOUT);
      throw error;
    });
    if (
      !stream &&
      (generation.aborted || (remainingMs && remainingMs() <= REPORT_MS))
    )
      return fail(FREE_EXECUTION_CODES.TIMEOUT);
    const usage = response.result?.usage;
    if (
      !usage ||
      cost(use, usage.inputTokens, usage.outputTokens) >
        BigInt(use.maxUsdMicros)
    )
      return fail(FREE_EXECUTION_CODES.LIMIT);
  } catch (error) {
    await reportCut(
      seller,
      use,
      progress,
      inputTokens,
      request,
      started && signal.aborted,
    ).catch((failure: unknown) =>
      refused(seller, FREE_CREDIT.reportPath, failure),
    );
    throw error;
  }
  const usage = response.result!.usage;
  try {
    await report(seller, use, usage.inputTokens, usage.outputTokens);
  } catch (error) {
    if (!progress?.text) throw error;
    refused(seller, FREE_CREDIT.reportPath, error);
  }
  signal.throwIfAborted();
  return response;
}
