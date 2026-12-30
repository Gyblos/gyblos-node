import { loadBuyerSelectionConfig } from '@gyblos/buyer/buyer-config-file';
import { buyerSignIn, sessionRequest } from '@gyblos/buyer/profile-login';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import { BUYER_AUTH_KEYS, BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { SOLANA_NETWORKS } from '@gyblos/config/network';

import { ERRORS, HOST } from '../constants';
import { freePolicy } from './execute';
import { operatorIdentity } from './identity';
import { checkDevice, type UI } from './login';

export function credentials(account: string, node: string) {
  const profile = buyerProfile(process.env, node, BUYER_AUTH_KEYS);
  const request = sessionRequest(BUYER_AUTH_ORIGIN, node);
  return { account, node, profile, request };
}

export async function operatorCredentials(initialize: boolean) {
  const {
    GATEWAY_OPERATOR_ID: account,
    GATEWAY_ACCOUNT: slot,
    GATEWAY_WELCOME: trial,
  } = process.env;
  if (
    !account ||
    !slot ||
    (trial !== undefined && trial !== HOST.zero) ||
    Object.keys(process.env).some(
      (key) =>
        key.startsWith('GATEWAY_MANAGED_') ||
        key.startsWith('GATEWAY_MERCHANT_'),
    )
  )
    throw Error(ERRORS.CONFIG);
  const node = await operatorIdentity(
    slot,
    account,
    SOLANA_NETWORKS.MAINNET,
    initialize,
  );
  const policy = await loadBuyerSelectionConfig(process.env);
  if (!policy || !freePolicy(policy)) throw Error(ERRORS.CONFIG);
  const result = credentials(account, node);
  const saved = await result.profile.read();
  if (saved && (saved.accountId !== account || saved.useUsdc !== undefined))
    throw Error(ERRORS.AUTH);
  return result;
}

type Terminal = Pick<UI, 'display' | 'wait'>;
export async function loginOperator(ui: Terminal) {
  const { account, node, profile, request } = await operatorCredentials(true);
  const user = await buyerSignIn(profile, node, request, {
    display(uri, code) {
      checkDevice(uri, code);
      ui.display(uri, code);
    },
    wait: ui.wait,
    now: Date.now,
    confirm: async (id) => id === account,
  });
  if (user !== account) throw Error(ERRORS.AUTH);
}
