import { MAINNET, MAINNET_USDC } from '@gyblos/config';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { boundedText } from '@gyblos/core/engine-http';
import {
  FREE_CREDIT,
  FREE_EXECUTION_CODES,
  V2_PRICING,
} from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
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
import type { Signer } from '@gyblos/protocol/signing';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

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

export async function serveWelcome(
  seller: WelcomeSeller,
  prices: TokenPricesV2,
  request: FreeExecutionRequest,
  inputTokens: number,
  signal: AbortSignal,
  run: (generation: AbortSignal) => Promise<FreeExecutionResponse>,
  remainingMs?: () => number,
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
  let response: FreeExecutionResponse;
  try {
    signal.throwIfAborted();
    const reserveMs = POST_MS * 2;
    const budget = remainingMs
      ? Math.floor(remainingMs() - reserveMs)
      : undefined;
    if (budget !== undefined && budget <= 0)
      return fail(FREE_EXECUTION_CODES.TIMEOUT);
    const generation =
      budget === undefined
        ? signal
        : AbortSignal.any([signal, AbortSignal.timeout(budget)]);
    response = await run(generation).catch((error: unknown) => {
      if (!signal.aborted && generation.aborted)
        return fail(FREE_EXECUTION_CODES.TIMEOUT);
      throw error;
    });
    signal.throwIfAborted();
    if (generation.aborted || (remainingMs && remainingMs() <= reserveMs))
      return fail(FREE_EXECUTION_CODES.TIMEOUT);
    const usage = response.result?.usage;
    if (
      !usage ||
      cost(use, usage.inputTokens, usage.outputTokens) >
        BigInt(use.maxUsdMicros)
    )
      return fail(FREE_EXECUTION_CODES.LIMIT);
  } catch (error) {
    await report(seller, use, 0, 0).catch((failure: unknown) =>
      refused(seller, FREE_CREDIT.reportPath, failure),
    );
    throw error;
  }
  const usage = response.result?.usage;
  await report(seller, use, usage?.inputTokens ?? 0, usage?.outputTokens ?? 0);
  return response;
}
