import { once } from 'node:events';
import { lstatSync } from 'node:fs';

import {
  HOME_ENVIRONMENT,
  homeLayout,
  type HomeEnvironment,
} from '@gyblos/config/home';
import { merchantSessionPathsIn } from '@gyblos/config/home-payments';
import { trackOperation } from '@gyblos/node/operation';
import { P2P_ROLES, type P2PRole } from '@gyblos/protocol/constants';
import {
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import {
  DIAGNOSTICS as DIAG,
  ERRORS,
  MANAGED_ACCOUNT_PREFIX,
  STATUS,
} from '../constants';
import { parseJson, record } from '../contract';
import { MERCHANT_CLOSE } from '../merchant/batch-constants';
import { createMerchantEngine } from '../merchant/engine';
import { openMerchantJournal } from '../merchant/journal';
import { openMerchantRuntime } from '../merchant/runtime';
import { merchantTerms } from '../merchant/runtime-session';
import {
  createMerchantOperator,
  merchantHandler,
  merchantOffer,
} from '../merchant/service';
import { merchantClient, merchantServer } from '../merchant/transport';
import { checkToken, MAX_PORT } from '../merchant/transport-constants';
import { fault } from '../native-log';
import { link } from './link';

const host = {
  runtime: openMerchantRuntime,
  journal: openMerchantJournal,
  handler: merchantHandler,
  operator: createMerchantOperator,
  listen: merchantServer,
  bridge: link,
};
type Stop = () => void | Promise<void>;

function engine(
  text: string,
  offer: ReturnType<typeof merchantOffer>,
  token: string,
) {
  const value = parseJson(text);
  if (
    !record(value) ||
    Object.keys(value).some(
      (key) => !['endpoint', 'upstreamModel', 'apiKey'].includes(key),
    ) ||
    typeof value.endpoint !== 'string' ||
    typeof value.upstreamModel !== 'string' ||
    (value.apiKey !== undefined && typeof value.apiKey !== 'string') ||
    value.apiKey === token
  )
    throw Error(ERRORS.CONFIG);
  return createMerchantEngine({
    endpoint: value.endpoint,
    model: offer.model,
    upstreamModel: value.upstreamModel,
    maxConcurrentRequests: offer.capacity,
    apiKey: value.apiKey,
  });
}
function connector(
  environment: HomeEnvironment,
  seller: string,
  capacity: number,
) {
  const { GATEWAY_TOKEN: token, GATEWAY_ORIGIN: origin } = environment;
  if (
    !token ||
    !origin ||
    !origin.startsWith('https://') ||
    new URL(origin).origin !== origin
  )
    throw Error(ERRORS.CONFIG);
  checkToken(token);
  return { account: MANAGED_ACCOUNT_PREFIX + seller, token, origin, capacity };
}
function configured(environment: HomeEnvironment, args: readonly string[]) {
  const role = environment.GATEWAY_MERCHANT_ROLE;
  const close = args[0] === MERCHANT_CLOSE;
  if (
    (role !== P2P_ROLES.BUYER && role !== P2P_ROLES.SELLER) ||
    args.length > 1 ||
    (args.length !== 0 && !close)
  )
    throw Error(ERRORS.CONFIG);
  const terms = merchantTerms(
    parseJson(environment.GATEWAY_MERCHANT_TERMS ?? ''),
    Date.now(),
  );
  const wallet = {
    [HOME_ENVIRONMENT.product]: homeLayout(environment).root,
    GATEWAY_MERCHANT_ROLE: role,
    GATEWAY_MERCHANT_HOME: environment.GATEWAY_MERCHANT_HOME,
    GATEWAY_MERCHANT_TERMS: JSON.stringify(terms),
  };
  merchantSessionPathsIn(wallet, role);
  const transport =
    role === P2P_ROLES.SELLER && close
      ? undefined
      : configuredTransport(environment, role, terms, close);
  return { wallet, role, close, transport };
}
function configuredTransport(
  environment: HomeEnvironment,
  role: P2PRole,
  terms: PaymentSessionTerms,
  close: boolean,
) {
  const {
    GATEWAY_MERCHANT_TOKEN: token,
    GATEWAY_MERCHANT_PORT: port,
    GATEWAY_MERCHANT_ENGINE: upstream,
    GATEWAY_MERCHANT_ORIGIN: origin,
  } = environment;
  if (
    !token ||
    environment.GATEWAY_ACCOUNT !== undefined ||
    environment.GATEWAY_WELCOME !== undefined ||
    environment.GATEWAY_FREE_NODES !== undefined ||
    environment.GATEWAY_MANAGED_MODELS !== undefined ||
    environment.GATEWAY_MANAGED_CAPACITY !== undefined ||
    environment.GATEWAY_MANAGED_BUYER_KEY !== undefined ||
    environment.GATEWAY_MANAGED_BUYER_PORT !== undefined
  )
    throw Error(ERRORS.CONFIG);
  checkToken(token);
  const offer = merchantOffer(
    parseJson(environment.GATEWAY_MERCHANT_OFFER ?? ''),
  );
  if (BigInt(offer.maxBatchAtomic) > BigInt(terms.depositAtomic))
    throw Error(ERRORS.CONFIG);
  if (role === P2P_ROLES.SELLER) {
    if (
      environment.GATEWAY_TOKEN !== undefined ||
      environment.GATEWAY_ORIGIN !== undefined ||
      origin !== undefined ||
      !upstream ||
      !port ||
      !/^[1-9][0-9]{0,4}$/.test(port) ||
      Number(port) > MAX_PORT
    )
      throw Error(ERRORS.CONFIG);
    return {
      role,
      offer,
      token,
      port: Number(port),
      engine: engine(upstream, offer, token),
    };
  }
  if (
    port !== undefined ||
    upstream !== undefined ||
    !origin ||
    environment.GATEWAY_TOKEN === token ||
    environment.GATEWAY_ORIGIN === origin
  )
    throw Error(ERRORS.CONFIG);
  const client = merchantClient({ origin, token });
  const bridge = close
    ? undefined
    : connector(environment, terms.sellerNodeId, offer.capacity);
  return { role, offer, client, bridge };
}

function admission<Input extends unknown[]>(
  signal: AbortSignal,
  stops: Stop[],
  run: (...input: Input) => Promise<Response>,
  drain: () => Promise<void>,
) {
  const pending = new Set<Promise<unknown>>();
  let closing = false;
  stops.push(async () => {
    closing = true;
    await Promise.allSettled(pending);
    await drain();
  });
  return (...input: Input) =>
    closing || signal.aborted
      ? Promise.resolve(Response.json({}, { status: STATUS.DOWN }))
      : trackOperation(pending, run(...input));
}

async function serve(
  settings: ReturnType<typeof configured>,
  ports: typeof host,
  signal: AbortSignal,
  stops: Stop[],
) {
  const { wallet, transport } = settings;
  if (signal.aborted) return;
  const runtime = await ports.runtime(wallet);
  stops.push(() => runtime.dispose());
  if (signal.aborted) return;
  if (runtime.role !== settings.role) throw Error(ERRORS.CONFIG);
  const localClose = settings.role === P2P_ROLES.SELLER && settings.close;
  if (
    localClose &&
    !lstatSync(runtime.journalPath, { throwIfNoEntry: false })?.isFile()
  )
    throw Error(ERRORS.REVIEW);
  const { buyerNodeId, sellerNodeId } = runtime.terms;
  const journal = ports.journal({
    path: runtime.journalPath,
    role: runtime.role,
    buyerNodeId,
    sellerNodeId,
  });
  stops.push(() => journal.close());
  if (runtime.role === P2P_ROLES.SELLER && localClose) {
    const current = runtime.snapshot();
    if (
      !current?.channelId ||
      current.state !== SESSION_STATES.OPEN ||
      current.reservedAtomic !== '0' ||
      journal.active(current.channelId)
    )
      throw Error(ERRORS.REVIEW);
    await runtime.close();
    return;
  }
  if (!transport) throw Error(ERRORS.CONFIG);
  const { offer } = transport;
  if (
    runtime.role === P2P_ROLES.SELLER &&
    transport.role === P2P_ROLES.SELLER
  ) {
    const handler = ports.handler({
      runtime,
      journal,
      offer,
      engine: transport.engine,
    });
    const receive = admission(signal, stops, handler, () => handler.drain());
    const server = await ports.listen(
      {
        port: transport.port,
        token: transport.token,
        onFailure: () => fault(DIAG.phase.REQUEST),
      },
      receive,
    );
    stops.push(() => server.close());
    if (!signal.aborted) await once(signal, 'abort');
    return;
  }
  if (runtime.role !== P2P_ROLES.BUYER || transport.role !== P2P_ROLES.BUYER)
    throw Error(ERRORS.CONFIG);
  const service = ports.operator({
    runtime,
    journal,
    offer,
    client: transport.client,
  });
  const run = admission(signal, stops, service.run, () => service.drain());
  if (settings.close) {
    await service.closeChannel();
    return;
  }
  await service.recover();
  if (!signal.aborted && transport.bridge)
    await ports.bridge(transport.bridge, run, signal);
}

export async function runMerchantHost(
  environment: HomeEnvironment,
  args: readonly string[],
  signal: AbortSignal,
  adapters: Partial<typeof host> = {},
) {
  let settings: ReturnType<typeof configured>;
  try {
    settings = configured(environment, args);
  } catch {
    throw Error(ERRORS.CONFIG);
  }
  const stops: Stop[] = [];
  let cleanupFailed = false;
  try {
    await serve(settings, { ...host, ...adapters }, signal, stops);
  } finally {
    for (const stop of stops.reverse()) {
      try {
        await stop();
      } catch {
        cleanupFailed = true;
        fault(DIAG.phase.CLOSE);
      }
    }
  }
  if (cleanupFailed) throw Error(ERRORS.FAILED);
}
