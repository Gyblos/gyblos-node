import { MANAGED_CHAT } from '@gyblos/buyer/constants';
import { startFreeBuyer, type BuyerHost } from '@gyblos/buyer/free-startup';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import {
  COMMANDS,
  ERRORS,
  HOST,
  JSON_TYPE,
  SHARED,
  STATUS,
  type Command,
} from '../constants';
import {
  parseFreeNodes,
  record,
  safeChat,
  type Chat,
  type FreeNode,
} from '../contract';
import { catalog } from './catalog';
import { execution } from './execute';
import { buyerIdentity } from './identity';
import { buyerLogin } from './login';
import { credentials, operatorCredentials } from './operator';
import { sharedPromotions } from './promotions';
import { sponsored } from './trial';

export { sharedPromotions };
export { buyerIdentity } from './identity';
export { freePolicy, execution } from './execute';
export { sponsored } from './trial';
export { devices } from './login';
export { managedBuyer } from './managed';
export { receiver } from './link';
export { offersFrom } from './catalog';
export async function buyer(
  account: string,
  nodes: FreeNode[],
  welcome: boolean,
) {
  const list = catalog(nodes, welcome);
  const node = await buyerIdentity(account, SOLANA_NETWORKS.MAINNET);
  return connector(credentials(account, node), nodes, list, {
    shared: false,
    welcome,
  });
}
export async function sharedHost() {
  const nodes = parseFreeNodes(process.env.GATEWAY_FREE_NODES ?? '[]');
  const flag = process.env.GATEWAY_SHARED_PROMOTIONS;
  const promotions = flag === SHARED.enabled;
  if (
    (!nodes.length && !promotions) ||
    (flag !== undefined && flag !== HOST.zero && !promotions)
  )
    throw Error(ERRORS.CONFIG);
  const list = catalog(nodes, promotions);
  return connector(await operatorCredentials(false), nodes, list, {
    shared: true,
    welcome: false,
    promotions,
  });
}
async function connector(
  { account, node, profile, request }: ReturnType<typeof credentials>,
  nodes: FreeNode[],
  list: ReturnType<typeof catalog>,
  {
    shared,
    welcome,
    promotions = false,
  }:
    | { shared: true; welcome: false; promotions: boolean }
    | { shared: false; welcome: boolean; promotions?: never },
) {
  const login = shared
    ? undefined
    : buyerLogin(account, node, profile, request);
  const grants = shared ? sharedPromotions(node) : undefined;
  const trial = sponsored(profile, request, account, welcome, list);
  if (shared && (await trial.access()) !== STATUS.OK) throw Error(ERRORS.AUTH);
  const extra =
    welcome || promotions
      ? WELCOME_NODES.filter(
          (candidate) => !nodes.some((item) => item.id === candidate.id),
        ).map(({ node, id }) => ({
          node,
          id,
          variant: null,
          quantization: null,
        }))
      : [];
  const policy = execution([...nodes, ...extra], list, grants);
  const host = hostedBuyer(policy);
  async function run(
    command: Command,
    body: unknown,
    signal: AbortSignal,
    maskScope?: string,
  ) {
    if (
      command === COMMANDS.RECEIPT ||
      (shared && command !== COMMANDS.MODELS && command !== COMMANDS.CHAT)
    )
      return Response.json({}, { status: STATUS.MISSING });
    if (login && command === COMMANDS.START) return login.start(body);
    if (login && command === COMMANDS.POLL) return login.poll(body);
    const access = await trial.access();
    if (access !== STATUS.OK) return Response.json({}, { status: access });
    if (command === COMMANDS.TRIAL || command === COMMANDS.CLAIM)
      return trial.describe(command === COMMANDS.CLAIM, signal);
    if (command === COMMANDS.MODELS) {
      const active =
        promotions || (await trial.active(signal).catch(() => false));
      const models = (await list())
        .filter((row) => !row.trial || active)
        .map(({ id, trial, priceCeilings }) => ({
          id,
          trial,
          ...(trial && { prices: priceCeilings }),
        }));
      return Response.json({ models, ...(promotions && { buyerNode: node }) });
    }
    const wrapped = record(body) && 'promotion' in body ? body : undefined;
    if (wrapped && (!promotions || Object.keys(wrapped).length !== 2))
      return Response.json({}, { status: STATUS.BAD });
    const data = safeChat(wrapped ? wrapped.chat : body);
    const target = (await list()).find((row) => row.id === data.model);
    if (
      !target ||
      (shared
        ? target.trial !== !!wrapped
        : target.trial && !(await trial.active(signal)))
    )
      return Response.json({}, { status: STATUS.MISSING });
    const dispatch = (id?: string) => host.send(data, signal, id, maskScope);
    return wrapped && grants
      ? grants.send(target.id, wrapped.promotion, dispatch)
      : dispatch();
  }
  return { run, close: host.close };
}

function hostedBuyer(policy: ReturnType<typeof execution>) {
  let running: Promise<BuyerHost> | undefined;
  async function send(
    data: Chat,
    signal: AbortSignal,
    queueId?: string,
    maskScope?: string,
  ) {
    signal.throwIfAborted();
    running ??= startFreeBuyer({ port: 0, execution: policy }).catch(
      (err: unknown) => {
        running = undefined;
        throw err;
      },
    );
    const host = await running;
    signal.throwIfAborted();
    return host.chat.request(host.url, {
      method: 'POST',
      headers: {
        'content-type': JSON_TYPE,
        ...(queueId && { [BUYER_API.QUEUE_ID_HEADER]: queueId }),
        [MANAGED_CHAT.maskScope]: maskScope ?? MANAGED_CHAT.singleRequest,
      },
      body: JSON.stringify(data),
      signal,
    });
  }
  return {
    send,
    close: async () => {
      await (await running)?.close();
    },
  };
}
