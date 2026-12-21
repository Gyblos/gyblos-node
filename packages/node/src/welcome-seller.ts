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

const CONFLICT = 409;
const POST_MS = 10000;
const MAX_REPLY_BYTES = 4096;
export interface WelcomeSeller {
  origin: string;
  nodes: readonly { id: string; node: string }[];
  sign: Signer;
  send: typeof fetch;
}

export function configuredWelcome(
  network: string,
  node: string,
  sign: Signer,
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
  };
}

async function post(
  seller: WelcomeSeller,
  path: string,
  body: unknown,
  field: string,
  useId: string,
  expected: number,
  retry = false,
) {
  const response = await seller.send(new URL(path, seller.origin), {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(POST_MS),
  });
  const value: unknown = JSON.parse(
    await boundedText(response, MAX_REPLY_BYTES),
  );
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
  )
    return fail(FREE_EXECUTION_CODES.UNSUPPORTED);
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
  const submit = (retry: boolean) =>
    post(
      seller,
      FREE_CREDIT.reportPath,
      { ...data, sellerSignature },
      'refundedUsdMicros',
      use.useId,
      Number(refund),
      retry,
    );
  await submit(false).catch(() => submit(true));
}

export async function serveWelcome(
  seller: WelcomeSeller,
  prices: TokenPricesV2,
  request: FreeExecutionRequest,
  inputTokens: number,
  signal: AbortSignal,
  run: () => Promise<FreeExecutionResponse>,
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
    response = await run();
  } catch (error) {
    await report(seller, use, 0, 0);
    throw error;
  }
  const usage = response.result?.usage;
  await report(seller, use, usage?.inputTokens ?? 0, usage?.outputTokens ?? 0);
  return response;
}
