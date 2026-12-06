import { randomUUID } from 'node:crypto';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { HomeEnvironment } from '@gyblos/config/home';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { OPENING_STATES } from '@gyblos/node/constants';
import {
  desktopOpening,
  grantMatchesRequest,
  type OpeningGrant,
  type OpeningGrantView,
} from '@gyblos/node/desktop-opening';
import type { BuyerSessionPolicy } from '@gyblos/node/session-policy';
import {
  controlAddress,
  controlAtomic,
  controlHex,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { readPrivateFile } from '@gyblos/runtime/private-file';

import { AutoSettingsError } from './auto-settings';
import { BUYER_SELECTION } from './constants';
import { parseBuyerSelectionConfig } from './selection-config';

export type {
  OpeningGrant,
  OpeningGrantView,
} from '@gyblos/node/desktop-opening';

export interface OpeningGrantRequest {
  questionDigest: string;
  sellerNodeId: string;
  owner: string;
  depositAtomic: string;
  lifetimeMs: number;
  perResponseMax: string;
}

export function parseOpeningGrantRequest(value: unknown): OpeningGrantRequest {
  try {
    const row = controlObject(value, [
      'questionDigest',
      'sellerNodeId',
      'owner',
      'depositAtomic',
      'lifetimeMs',
      'perResponseMax',
    ]);
    const depositAtomic = controlAtomic(row.depositAtomic);
    const perResponseMax = controlAtomic(row.perResponseMax);
    if (depositAtomic === '0' || perResponseMax === '0') throw new Error();
    if (BigInt(depositAtomic) > BigInt(BATCH_SESSION_DEFAULTS.maxDepositAtomic))
      throw new Error();
    return {
      questionDigest: controlHex(row.questionDigest),
      sellerNodeId: controlHex(row.sellerNodeId),
      owner: controlAddress(row.owner),
      depositAtomic,
      lifetimeMs: controlInteger(
        row.lifetimeMs,
        BATCH_SESSION_DEFAULTS.minLifetimeMs,
        BATCH_SESSION_DEFAULTS.maxLifetimeMs,
      ),
      perResponseMax,
    };
  } catch {
    throw new AutoSettingsError('Invalid replacement grant.');
  }
}

export async function armBuyerOpeningGrant(
  environment: HomeEnvironment,
  value: unknown,
): Promise<string> {
  const request = parseOpeningGrantRequest(value);
  const { path, exists } = await checkBuyerInit(environment);
  if (!exists) throw new AutoSettingsError('Run `gyblos buyer init` first.');
  const data = await readPrivateFile(path, BUYER_SELECTION.maxConfigBytes);
  if (!data) throw new AutoSettingsError('Missing buyer settings.');
  const config = parseBuyerSelectionConfig(JSON.parse(data));
  const session = config.session;
  if (!session?.fundedChannelId)
    throw new AutoSettingsError(
      'Existing-channel-only mode is not enabled; run `gyblos buyer existing-channel on` first.',
    );
  if (
    BigInt(request.depositAtomic) > BigInt(session.depositAtomic) ||
    request.lifetimeMs > session.lifetimeMs
  )
    throw new AutoSettingsError(
      'The grant exceeds the deposit or lifetime ceiling of the channel policy.',
    );
  const intent = randomUUID();
  if (
    !(await desktopOpening(environment).arm(intent, {
      ...request,
      previousChannelId:
        (await effectiveFundedChannelId(
          environment,
          session.fundedChannelId,
        )) ?? session.fundedChannelId,
    }))
  )
    throw new AutoSettingsError(
      'An earlier replacement deposit is still in flight; reconcile it before authorizing another.',
    );
  return intent;
}

export async function openingGrantView(
  environment: HomeEnvironment,
  id: string | undefined,
) {
  if (!id) return undefined;
  return desktopOpening(environment).view(id);
}

export async function effectiveFundedChannelId(
  environment: HomeEnvironment,
  pin: string | undefined,
) {
  if (!pin) return undefined;
  const view = await desktopOpening(environment).inspect();
  if (view?.previousChannelId === pin && view.channelId) return view.channelId;
  return pin;
}

export async function effectiveRenewalPolicy(
  environment: HomeEnvironment,
  session:
    | Pick<
        BuyerSessionPolicy,
        'fundedChannelId' | 'depositAtomic' | 'lifetimeMs'
      >
    | undefined,
) {
  if (!session) return undefined;
  return {
    ...session,
    fundedChannelId: await effectiveFundedChannelId(
      environment,
      session.fundedChannelId,
    ),
  };
}

export function grantAuthorizes(
  view: OpeningGrantView | undefined,
  request: {
    pin?: string;
    nodeId: string;
    owner: string;
    maxAtomic: string;
    questionDigest?: string;
  },
) {
  return (
    !!view?.grant &&
    view.state === OPENING_STATES.ARMED &&
    grantMatchesRequest(view.grant, {
      previousChannelId: request.pin,
      sellerNodeId: request.nodeId,
      owner: request.owner,
      maxAtomic: request.maxAtomic,
      questionDigest: request.questionDigest,
    })
  );
}

export async function openingIntentAuthorized(
  environment: HomeEnvironment,
  id: string,
  request: {
    pin?: string;
    nodeId: string;
    owner: string;
    maxAtomic: string;
    questionDigest?: string;
  },
) {
  const view = await openingGrantView(environment, id);
  if (!view) return false;
  if (!view.grant) return view.state === OPENING_STATES.ARMED;
  return grantAuthorizes(view, request);
}
