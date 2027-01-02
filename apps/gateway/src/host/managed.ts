import { MANAGED_CHAT as fields } from '@gyblos/buyer/constants';
import { LOCALHOST } from '@gyblos/config';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { BUYER_API_KEYS } from '@gyblos/protocol/buyer-api-keys';
import {
  controlAtomic,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { parseTokenPricesV2 } from '@gyblos/protocol/pricing-v2';

import {
  COMMANDS,
  DIAGNOSTICS as DIAG,
  ERRORS,
  JSON_TYPE,
  LIMITS,
  MANAGED_ACCOUNT_PREFIX,
  PROVIDERS,
  SSE,
  STATUS,
  TOKEN_PREFIX,
  type Command,
} from '../constants';
import { limitedText, parseJson, record, selectModel } from '../contract';
import { managedChat } from '../managed-chat';
import { nativeReceipt, nativeRelease } from '../managed-pricing';
import { fault } from '../native-log';
import { provenReleases } from '../proven-release';
import { nativeCapacity, responseCode, uuid } from '../wire';

type Send = (request: Request) => Promise<Response>;
function configured(settings: NodeJS.ProcessEnv) {
  const {
    GATEWAY_MANAGED_BUYER_KEY: key,
    GATEWAY_MANAGED_BUYER_PORT: port,
    GATEWAY_MANAGED_MODELS: list,
    GATEWAY_TOKEN: token,
    GATEWAY_ACCOUNT: account,
  } = settings;
  const url = 'http://' + LOCALHOST + ':' + port + fields.path;
  if (
    !account?.startsWith(MANAGED_ACCOUNT_PREFIX) ||
    !port ||
    !/^[1-9][0-9]{0,4}$/.test(port) ||
    !URL.canParse(url) ||
    !key ||
    !BUYER_API_KEYS.TOKEN_PATTERN.test(key) ||
    !token ||
    key === token ||
    token.length < LIMITS.secret ||
    settings.GATEWAY_FREE_NODES !== undefined ||
    settings.GATEWAY_WELCOME !== undefined ||
    !list
  )
    throw Error(ERRORS.CONFIG);
  const seller = account.slice(MANAGED_ACCOUNT_PREFIX.length);
  const entries = parseJson(list);
  if (
    !/^[a-f0-9]{64}$/.test(seller) ||
    !Array.isArray(entries) ||
    !entries.length
  )
    throw Error(ERRORS.CONFIG);
  const models = new Set<string>();
  for (const id of entries) {
    if (
      typeof id !== 'string' ||
      models.has(id) ||
      selectModel(id).provider !== PROVIDERS.GYBLOS
    )
      throw Error(ERRORS.CONFIG);
    models.add(id);
  }
  return { url, key, seller, models };
}
type Endpoint = ReturnType<typeof configured>;
function binding(
  endpoint: Endpoint,
  fieldsIn: Record<string, unknown>,
  model: unknown,
) {
  const { requestId, seller, maxAtomic, prices } = fieldsIn;
  const rates = parseTokenPricesV2(prices);
  const maximum = controlAtomic(maxAtomic);
  if (
    !uuid(requestId) ||
    seller !== endpoint.seller ||
    typeof model !== 'string' ||
    !endpoint.models.has(model) ||
    maximum === '0' ||
    (rates.inputAtomicPerMtok === '0' && rates.outputAtomicPerMtok === '0')
  )
    throw Error(ERRORS.BAD);
  return {
    requestId,
    seller,
    model,
    prices: rates,
    maxAtomic: maximum,
    headers: {
      authorization: TOKEN_PREFIX + endpoint.key,
      [fields.requestId]: requestId,
      [fields.seller]: seller,
      [fields.model]: model,
      [fields.maximum]: maximum,
      [fields.input]: rates.inputAtomicPerMtok,
      ...(rates.cachedInputAtomicPerMtok !== undefined && {
        [fields.cachedInput]: rates.cachedInputAtomicPerMtok,
      }),
      [fields.output]: rates.outputAtomicPerMtok,
    },
  };
}
const required = ['requestId', 'seller', 'maxAtomic', 'prices'];
function prepare(endpoint: Endpoint, body: unknown) {
  const input = controlObject(body, [...required, 'chat']);
  const { chat } = input;
  return { ...binding(endpoint, input, record(chat) && chat.model), chat };
}
function unsent(status: number) {
  return Response.json(
    { error: { [BUYER_API.NEVER_SENT_FIELD]: true } },
    { status },
  );
}
function unknownOutcome(status: number = STATUS.DOWN) {
  return Response.json({}, { status });
}
function bound(response: Response, requestId: string, seller: string) {
  return (
    response.headers.get(fields.requestId) === requestId &&
    response.headers.get(fields.seller) === seller
  );
}
async function refusal(response: Response) {
  const { status } = response;
  if (
    status < STATUS.BAD ||
    !responseCode(status) ||
    response.headers.get('content-type')?.split(';')[0] !== JSON_TYPE
  ) {
    await response.body?.cancel();
    return unknownOutcome();
  }
  const value = parseJson(await limitedText(response, LIMITS.console));
  if (
    !record(value) ||
    !record(value.error) ||
    BUYER_API.PAYMENT_FIELD in value ||
    BUYER_API.PAYMENT_FIELD in value.error
  )
    return unknownOutcome(status);
  const error = value.error;
  if (error[BUYER_API.NEVER_SENT_FIELD] === true) return unsent(status);
  if (
    error[BUYER_API.NEVER_SENT_FIELD] === false &&
    error[BUYER_API.UNCHARGED_FIELD] === true
  )
    return Response.json(
      {
        error: {
          [BUYER_API.NEVER_SENT_FIELD]: false,
          [BUYER_API.UNCHARGED_FIELD]: true,
        },
      },
      { status },
    );
  return unknownOutcome(status);
}
async function lookupReceipt(
  endpoint: Endpoint,
  body: unknown,
  signal: AbortSignal,
  send: Send,
  releases: ReturnType<typeof provenReleases>,
) {
  try {
    const input = controlObject(body, [...required, 'model']);
    const lookup = binding(endpoint, input, input.model);
    const { requestId, seller, model, prices, maxAtomic } = lookup;
    if (releases.has(requestId, JSON.stringify(lookup.headers)))
      return Response.json(
        {
          lineId: requestId,
          seller,
          model,
          prices,
          maxAtomic,
          error: { [BUYER_API.UNCHARGED_FIELD]: true },
        },
        { status: STATUS.UNPROCESSABLE },
      );
    const result = await send(
      new Request(endpoint.url, {
        headers: { ...lookup.headers, [fields.receipt]: '1' },
        redirect: 'error',
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(LIMITS.metadataTimeout),
        ]),
      }),
    );
    if (
      (result.status !== STATUS.OK && result.status !== STATUS.UNPROCESSABLE) ||
      !bound(result, lookup.requestId, lookup.seller) ||
      result.headers.get('content-type')?.split(';')[0] !== JSON_TYPE
    ) {
      await result.body?.cancel();
      return unknownOutcome();
    }
    const frame = parseJson(await limitedText(result, LIMITS.console));
    if (result.status === STATUS.UNPROCESSABLE)
      return Response.json(nativeRelease(frame, lookup), {
        status: STATUS.UNPROCESSABLE,
      });
    return Response.json(nativeReceipt(frame, lookup));
  } catch {
    if (!signal.aborted) fault(DIAG.phase.REQUEST);
    return unknownOutcome();
  }
}
function unread(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  let left = false;
  async function finish() {
    if (left) return;
    left = true;
    while (!(await reader.read()).done);
  }
  return new ReadableStream<Uint8Array>({
    start(out) {
      const leave = () => {
        if (!left) out.error(Error(ERRORS.UPSTREAM));
        void finish().catch(() => {});
      };
      if (signal.aborted) leave();
      else signal.addEventListener('abort', leave, { once: true });
    },
    async pull(out) {
      const { done, value } = await reader.read();
      if (left) return;
      if (done) out.close();
      else out.enqueue(value);
    },
    cancel: () => void finish().catch(() => {}),
  });
}
async function forward(
  endpoint: Endpoint,
  data: ReturnType<typeof prepare>,
  signal: AbortSignal,
  send: Send,
  maskScope?: string,
) {
  const { headers, requestId } = data;
  let submitted = false;
  try {
    const chat = managedChat(data.chat);
    const check = await send(
      new Request(endpoint.url, {
        headers,
        redirect: 'error',
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(LIMITS.metadataTimeout),
        ]),
      }),
    );
    const tag = check.headers.get('etag');
    await check.body?.cancel();
    if (
      check.status !== STATUS.EMPTY ||
      !bound(check, requestId, endpoint.seller) ||
      !tag ||
      !tag.startsWith('"') ||
      !tag.endsWith('"') ||
      !uuid(tag.slice(1, -1))
    )
      return unsent(STATUS.DOWN);
    const request = new Request(endpoint.url, {
      method: 'POST',
      headers: {
        ...headers,
        'if-match': tag,
        'content-type': JSON_TYPE,
        ...(maskScope && { [fields.maskScope]: maskScope }),
      },
      body: JSON.stringify(chat),
      signal: AbortSignal.timeout(LIMITS.cliTimeout),
      redirect: 'error',
    });
    signal.throwIfAborted();
    submitted = true;
    const result = await send(request);
    if (!bound(result, requestId, endpoint.seller)) {
      await result.body?.cancel();
      return unknownOutcome();
    }
    if (!result.ok) return await refusal(result);
    const media = chat.stream ? SSE : JSON_TYPE;
    if (
      result.status !== STATUS.OK ||
      !result.body ||
      result.headers.get('content-type')?.split(';')[0] !== media
    ) {
      await result.body?.cancel();
      return unknownOutcome();
    }
    return new Response(unread(result.body, signal), {
      headers: { 'content-type': media },
    });
  } catch {
    if (!signal.aborted) fault(DIAG.phase.REQUEST);
    return submitted ? unknownOutcome() : unsent(STATUS.DOWN);
  }
}
export function managedBuyer(settings: NodeJS.ProcessEnv, send: Send = fetch) {
  let endpoint: Endpoint;
  try {
    endpoint = configured(settings);
  } catch {
    throw Error(ERRORS.CONFIG);
  }
  const releases = provenReleases();
  return {
    nativeCapacity: nativeCapacity(settings.GATEWAY_MANAGED_CAPACITY),
    async run(
      command: Command,
      body: unknown,
      signal: AbortSignal,
      maskScope?: string,
    ) {
      if (command === COMMANDS.RECEIPT)
        return lookupReceipt(endpoint, body, signal, send, releases);
      if (command !== COMMANDS.CHAT) return unsent(STATUS.MISSING);
      let data: ReturnType<typeof prepare>;
      try {
        data = prepare(endpoint, body);
      } catch {
        return unsent(STATUS.BAD);
      }
      return releases.watch(
        data.requestId,
        () => forward(endpoint, data, signal, send, maskScope),
        JSON.stringify(data.headers),
      );
    },
    close: async () => {},
  };
}
