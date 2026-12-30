import {
  BUYER_SESSION_DEFAULT_POLICY,
  channelDepositInRange,
} from '@gyblos/config/batch-session';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { controlAtomic } from '@gyblos/protocol/control-validation';

// Coordinates one local-buyer startup and zero-only permission; it never retries a prompt.
import {
  parseChannelSettings,
  type ChannelSetting,
  type ChannelSettings,
  type WhenExhaustedSetting,
} from './channel-settings';
import { CHANNEL_DEPOSIT_RANGE_ERROR } from './funding/model';
import type { X402Budget } from './x402-budget';
import type { X402Client } from './x402-client';
import { paidChatSessionOpen, PaidSellerLimitError } from './x402-model';
import { patientStart, type Asks, type StartRetry } from './x402-start-retry';
import { X402_ACTION } from './x402/constants';

export interface ChannelTerms {
  automatic: boolean;
  depositAtomic: string;
}
export interface ChannelTermsPort {
  configureChannels?(input: Record<string, unknown>): Promise<boolean> | false;
}
function channelTermsInput(input: Record<string, unknown>) {
  if (
    typeof input.policyId !== 'string' ||
    typeof input.automatic !== 'boolean' ||
    typeof input.depositAtomic !== 'string'
  )
    throw new PaidSellerLimitError('Invalid payment channel settings.');
  return {
    policyId: input.policyId,
    terms: {
      automatic: input.automatic,
      depositAtomic: controlAtomic(input.depositAtomic),
    },
  };
}
interface Service {
  start(
    maxAtomic?: string,
    autoPrices?: TokenPricesV2 | null,
  ): Promise<{ url: string; token: string }>;
  stop(): Promise<void>;
  stopWhenIdle?(): Promise<boolean>;
  retireWhenIdle?(): Promise<boolean>;
  setWhenExhausted?(setting: WhenExhaustedSetting): Promise<void>;
  setMaxChannels?(count: number): Promise<void>;
  readChannelSettings?(): Promise<unknown>;
  setChannelTerms?(terms: ChannelTerms): Promise<void>;
  setPayer?(address: string): Promise<void>;
  connected?(): void;
  close(): Promise<void>;
}
async function reconcileFreePermission(
  client: X402Client,
  budget: X402Budget,
  check: () => void,
) {
  const current = await budget.summary();
  check();
  const policy = client.policy();
  if (
    policy &&
    current.active &&
    !current.blocked &&
    current.policy?.maxAtomic === '0' &&
    current.limitAtomic === '0' &&
    current.spentAtomic === '0' &&
    current.policy.policyId !== policy.policyId
  ) {
    await budget.finish();
    check();
  }
  if (
    client.policy()?.maxAtomic === '0' &&
    !(await budget.summary()).active &&
    !current.blocked
  )
    await client.authorize('0');
  check();
}
function checkAutoLimits(
  policy: ReturnType<X402Client['policy']>,
  maxAtomic: string,
  autoPrices?: TokenPricesV2 | null,
) {
  if (autoPrices !== undefined && !policy?.autoRoutes?.length)
    throw new PaidSellerLimitError(
      'This buyer does not support changing Auto in Billing.',
    );
  if (
    autoPrices &&
    BigInt(maxAtomic) >
      BigInt(
        policy?.depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic,
      )
  )
    throw new PaidSellerLimitError(
      'The maximum per response exceeds the channel deposit.',
    );
}
function assertConfigurableBudget(
  current: Awaited<ReturnType<X402Budget['summary']>>,
) {
  if (!current.available || current.blocked)
    throw new PaidSellerLimitError(
      'Review unfinished payments before changing the maximum.',
    );
  if (paidChatSessionOpen(current))
    throw new PaidSellerLimitError(
      'Finish the current chat budget in Billing before changing the maximum.',
    );
}
interface ManagedPorts extends Asks {
  service: Service;
  client: X402Client;
  budget: X402Budget;
  check: () => void;
}
async function connectManaged(
  { service, client, budget, check, ask }: ManagedPorts,
  maxAtomic?: string,
  autoPrices?: TokenPricesV2 | null,
) {
  if ((await budget.summary()).blocked)
    throw new Error('Spending needs review');
  check();
  const connection = await ask(() => service.start(maxAtomic, autoPrices));
  try {
    check();
    const connectedPolicy = await client.connect(
      connection.url,
      connection.token,
      true,
    );
    if (
      maxAtomic !== undefined &&
      (connectedPolicy.maxAtomic !== maxAtomic ||
        (autoPrices === null && connectedPolicy.paidAuto) ||
        (autoPrices &&
          (!connectedPolicy.paidAuto ||
            connectedPolicy.autoPrices?.inputAtomicPerMtok !==
              autoPrices.inputAtomicPerMtok ||
            connectedPolicy.autoPrices.outputAtomicPerMtok !==
              autoPrices.outputAtomicPerMtok)) ||
        !connectedPolicy.depositAtomic ||
        !connectedPolicy.lifetimeMs)
    )
      throw new PaidSellerLimitError(
        'The buyer could not apply the selected channel settings.',
      );
    check();
    await reconcileFreePermission(client, budget, check);
    setImmediate(() => service.connected?.());
    return connection;
  } catch (error) {
    client.disconnect();
    await service.stop();
    throw error;
  }
}
const CONTINUE_LIMIT_ERROR =
  'The continue limit must cover one channel deposit.';
async function restartWith(
  { service, check }: Pick<ManagedPorts, 'service' | 'check'>,
  reconnect: () => Promise<void>,
  write: () => Promise<void> | undefined,
) {
  if (!(await service.stopWhenIdle?.()))
    throw new PaidSellerLimitError(
      'Wait for the current buyer request to finish.',
    );
  check();
  try {
    await write();
  } catch (error) {
    await reconnect().catch(() => {});
    throw error;
  }
  await reconnect();
}
export function managedChannelBuyer(client: X402Client) {
  return client.managed() && !!client.policy()?.depositAtomic;
}
async function changeWhenExhausted(
  { service, client, budget, check }: ManagedPorts,
  owner: Awaited<ReturnType<Service['start']>> | undefined,
  policyId: string,
  setting: ChannelSetting,
  reconnect: () => Promise<void>,
) {
  const write =
    'maxChannels' in setting
      ? service.setMaxChannels
      : service.setWhenExhausted;
  if (!owner || !service.stopWhenIdle || !write)
    throw new PaidSellerLimitError(
      'Only an idle buyer managed by this app can change channel settings.',
    );
  assertConfigurableBudget(await budget.summary());
  check();
  client.assertPolicyChange(owner, policyId);
  if (!managedChannelBuyer(client))
    throw new PaidSellerLimitError(
      'This setting requires a paid buyer managed by this app.',
    );
  if (
    'mode' in setting &&
    setting.mode === CHANNEL_WHEN_EXHAUSTED.CONTINUE &&
    BigInt(setting.budgetAtomic) < BigInt(client.policy()!.depositAtomic!)
  )
    throw new PaidSellerLimitError(CONTINUE_LIMIT_ERROR);
  await restartWith({ service, check }, reconnect, () =>
    'maxChannels' in setting
      ? service.setMaxChannels?.(setting.maxChannels)
      : service.setWhenExhausted?.(setting),
  );
}
async function changeChannelTerms(
  { service, client, budget, check }: ManagedPorts,
  owner: Awaited<ReturnType<Service['start']>> | undefined,
  policyId: string,
  terms: ChannelTerms,
  reconnect: () => Promise<void>,
) {
  if (!owner || !service.stopWhenIdle || !service.setChannelTerms)
    throw new PaidSellerLimitError(
      'Only an idle buyer managed by this app can change channel settings.',
    );
  if (!channelDepositInRange(BigInt(terms.depositAtomic)))
    throw new PaidSellerLimitError(CHANNEL_DEPOSIT_RANGE_ERROR);
  assertConfigurableBudget(await budget.summary());
  check();
  client.assertPolicyChange(owner, policyId);
  const policy = client.policy();
  const renewal = policy?.renewalBudgetAtomic;
  if (renewal !== undefined && BigInt(renewal) < BigInt(terms.depositAtomic))
    throw new PaidSellerLimitError(CONTINUE_LIMIT_ERROR);
  if (
    policy &&
    terms.depositAtomic !== policy.depositAtomic &&
    BigInt(policy.maxAtomic) > BigInt(terms.depositAtomic)
  )
    throw new PaidSellerLimitError(
      'The maximum per response exceeds the channel deposit.',
    );
  await restartWith({ service, check }, reconnect, () =>
    service.setChannelTerms?.(terms),
  );
}
async function changePayer(
  { service, client, budget, check }: ManagedPorts,
  owner: Awaited<ReturnType<Service['start']>> | undefined,
  address: string,
  reconnect: () => Promise<void>,
) {
  if (!owner || !service.stopWhenIdle || !service.setPayer)
    throw new PaidSellerLimitError(
      'Only an idle buyer managed by this app can change its paying wallet.',
    );
  assertConfigurableBudget(await budget.summary());
  check();
  client.assertPolicyChange(owner, client.policy()?.policyId);
  await restartWith({ service, check }, reconnect, () =>
    service.setPayer?.(address),
  );
}
export function automaticBuyer(
  service: Service,
  client: X402Client,
  budget: X402Budget,
  retry?: StartRetry,
) {
  let closed = false;
  let ready: Promise<void> | null = null;
  let owned: { url: string; token: string } | undefined;
  let change: Promise<void> | null = null;
  let channels: ChannelSettings | undefined;
  const check = () => {
    if (closed) throw new Error('Local buyer is stopping');
  };
  const ask = patientStart(client, budget, () => !closed && !change, retry);
  const ports = { service, client, budget, check, ask };
  const reconnect = async (
    maxAtomic?: string,
    autoPrices?: TokenPricesV2 | null,
  ) => {
    check();
    owned = await connectManaged(ports, maxAtomic, autoPrices);
    channels = managedChannelBuyer(client)
      ? parseChannelSettings(
          await service.readChannelSettings?.().catch(() => undefined),
        )
      : undefined;
    ready = Promise.resolve();
  };
  const update = (operation: () => Promise<void>) => {
    check();
    if (change)
      throw new PaidSellerLimitError(
        'Wait for the buyer settings to finish updating.',
      );
    change = operation().finally(() => {
      change = null;
    });
    return change;
  };
  return {
    start(): Promise<void> {
      if (closed) return Promise.reject(new Error('Local buyer is stopping'));
      if (change) return change;
      if (owned && !client.policy()) {
        ready = null;
        owned = undefined;
      }
      return (ready ??= reconnect().catch((error: unknown) => {
        ready = null;
        throw error;
      }));
    },
    changing: () => change !== null,
    channelSettings: () => (owned ? channels : undefined),
    configureWhenExhausted(setting: ChannelSetting, policyId: string) {
      return update(() =>
        changeWhenExhausted(ports, owned, policyId, setting, reconnect),
      );
    },
    configureChannels(input: Record<string, unknown>) {
      if (input.action !== X402_ACTION.CONFIGURE_CHANNELS) return false;
      const { policyId, terms } = channelTermsInput(input);
      return update(() =>
        changeChannelTerms(ports, owned, policyId, terms, reconnect),
      ).then(() => true);
    },
    rebindPayer: (address: string) =>
      update(() => changePayer(ports, owned, address, reconnect)),
    configure(
      maxAtomic: string,
      policyId?: string,
      autoPrices?: TokenPricesV2 | null,
    ) {
      return update(async () => {
        await ready?.catch(() => {});
        check();
        assertConfigurableBudget(await budget.summary());
        check();
        checkAutoLimits(client.policy(), maxAtomic, autoPrices);
        client.disconnectForPolicyChange(owned, policyId);
        ready = null;
        owned = undefined;
        await service.stop();
        await reconnect(maxAtomic, autoPrices);
      });
    },
    recover(run: () => Promise<unknown>) {
      let result: unknown = null;
      return update(async () => {
        await ready?.catch(() => {});
        check();
        if (!client.idle() || (owned && !(await service.stopWhenIdle?.())))
          throw new PaidSellerLimitError(
            'Wait for the current buyer request to finish.',
          );
        ready = null;
        owned = undefined;
        try {
          check();
          result = await run();
        } finally {
          await reconnect().catch(() => {});
        }
      }).then(() => result);
    },
    async retire() {
      if (closed || change !== null || !client.idle()) return false;
      let retired = false;
      await update(async () => {
        retired = (await service.retireWhenIdle?.()) ?? false;
        closed ||= retired;
      });
      if (!retired) return false;
      client.disconnect();
      await ready?.catch(() => {});
      return true;
    },
    async close() {
      closed = true;
      await service.close();
      await ready?.catch(() => {});
      await change?.catch(() => {});
    },
  };
}
