import { startFreeBuyer, type BuyerHost } from '@gyblos/buyer/free-startup';
import { sessionRequest } from '@gyblos/buyer/profile-login';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import { BUYER_AUTH_KEYS, BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { SOLANA_NETWORKS } from '@gyblos/config/network';

import { COMMANDS, JSON_TYPE, STATUS, type Command } from '../constants';
import { safeChat, type FreeNode } from '../contract';
import { catalog } from './catalog';
import { execution } from './execute';
import { buyerIdentity } from './identity';
import { buyerLogin } from './login';
import { sponsored } from './trial';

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
  const profile = buyerProfile(process.env, node, BUYER_AUTH_KEYS);
  const request = sessionRequest(BUYER_AUTH_ORIGIN, node);
  const login = buyerLogin(account, node, profile, request);
  const trial = sponsored(profile, request, account, welcome, list);
  const extra = welcome
    ? WELCOME_NODES.filter(
        (candidate) => !nodes.some((item) => item.id === candidate.id),
      ).map(({ node, id }) => ({ node, id, variant: null, quantization: null }))
    : [];
  const policy = execution([...nodes, ...extra], list);
  let running: Promise<BuyerHost> | undefined;
  function start() {
    running ??= startFreeBuyer({ port: 0, execution: policy }).catch(
      (err: unknown) => {
        running = undefined;
        throw err;
      },
    );
    return running;
  }
  async function run(command: Command, body: unknown, signal: AbortSignal) {
    if (command === COMMANDS.RECEIPT)
      return Response.json({}, { status: STATUS.MISSING });
    if (command === COMMANDS.START) return login.start(body);
    if (command === COMMANDS.POLL) return login.poll(body);
    const access = await trial.access();
    if (access !== STATUS.OK) return Response.json({}, { status: access });
    if (command === COMMANDS.TRIAL || command === COMMANDS.CLAIM)
      return trial.describe(command === COMMANDS.CLAIM, signal);
    if (command === COMMANDS.MODELS) {
      const active = await trial.active(signal).catch(() => false);
      const models = (await list())
        .filter((row) => !row.trial || active)
        .map(({ id, trial }) => ({ id, trial }));
      return Response.json({ models });
    }
    const data = safeChat(body);
    const target = (await list()).find((row) => row.id === data.model);
    if (!target || (target.trial && !(await trial.active(signal))))
      return Response.json({}, { status: STATUS.MISSING });
    signal.throwIfAborted();
    const host = await start();
    return host.chat.request(host.url, {
      method: 'POST',
      headers: { 'content-type': JSON_TYPE },
      body: JSON.stringify(data),
      signal,
    });
  }
  return {
    run,
    close: async () => {
      await (await running)?.close();
    },
  };
}
