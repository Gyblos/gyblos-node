import { BUYER_RELAY_ONLY_ENV } from '@gyblos/config';
import { BUYER_TRANSPORT, buyerTransport } from '@gyblos/config/network';
import { createHttpsBuyer, routeBuyerPeers } from '@gyblos/node/peer';
import { peerIdentity } from '@gyblos/node/roles';
import { bindEndpoint } from '@gyblos/transport-iroh/endpoint';
import { assertRelayConfiguration } from '@gyblos/transport-iroh/relays';

import { FREE_BUYER_STARTUP } from './constants';
import { buyerNodeSecret, refuse } from './startup-refusal';

export async function openBuyerPeer(
  nodeId: string,
  customBind?: typeof bindEndpoint,
) {
  const relayOnly = process.env[BUYER_RELAY_ONLY_ENV] === '1';
  const mode = buyerTransport(process.env);
  const secret = await buyerNodeSecret();
  const identity = await peerIdentity(secret);
  if (identity.nodeId !== nodeId) refuse(FREE_BUYER_STARTUP.NODE_KEY);
  if (mode === BUYER_TRANSPORT.AUTO) assertRelayConfiguration();
  const bind = () =>
    (customBind ?? bindEndpoint)(secret, {
      relayOnly,
      http: false,
      bindAddress: relayOnly ? undefined : process.env.GYBLOS_IROH_BIND,
      externalAddress: process.env.GYBLOS_IROH_EXTERNAL_ADDR || undefined,
    });
  const native =
    mode === BUYER_TRANSPORT.IROH ||
    (mode === BUYER_TRANSPORT.AUTO &&
      (customBind ||
        process.env.GYBLOS_IROH_BIND ||
        process.env.GYBLOS_IROH_EXTERNAL_ADDR))
      ? await bind()
      : undefined;
  if (native && native.id().toString() !== nodeId) {
    await native.close();
    refuse(FREE_BUYER_STARTUP.NODE_KEY);
  }
  const endpoint = routeBuyerPeers(
    mode,
    createHttpsBuyer(identity),
    bind,
    native,
  );
  return { endpoint, relayOnly, signer: identity.signer };
}
