import { WELCOME_STATUS } from '@gyblos/config/desktop-login';

import { ERRORS, FUNDING, GITHUB_WEB, PATHS, PROVIDERS } from '../constants';
import { PAGES, type Page } from './constants';
import {
  catalog,
  consoleClient,
  github,
  setup,
  trial,
  type Catalog,
  type Key,
  type Summary,
  type Trial,
} from './data';

export function loginOptions(value: unknown) {
  const config = setup.parse(value);
  const web = config.github === true;
  const device = web ? config.device === true : config.device !== false;
  if (!web && (!device || config.open)) throw Error(ERRORS.CONFIG);
  return {
    github: web,
    device,
    multiple: config.multiple,
    ...(config.open && { open: true }),
    ...(config.analytics && { analytics: config.analytics }),
  };
}

export async function githubStart(signal: AbortSignal, revision?: string) {
  const result = await consoleClient(undefined, revision).call(
    PATHS.github,
    github,
    {},
    signal,
  );
  const url = new URL(result.url);
  if (
    url.username ||
    url.password ||
    url.hash ||
    !url.search ||
    url.origin + url.pathname !== GITHUB_WEB.authorize
  )
    throw Error(ERRORS.BAD);
  return url.href;
}

export function sharedPromotions(
  account: Pick<Summary, 'shared' | 'promotions'>,
) {
  return account.shared === true && account.promotions === true;
}

export function canClaim(credit?: Trial) {
  return credit?.state === WELCOME_STATUS.ELIGIBLE && !!credit.models?.length;
}

export function creditLines({
  welcome,
  enabled,
  available,
}: {
  welcome?: Trial;
  enabled: boolean;
  available?: number;
}) {
  return [
    ...(welcome?.state === WELCOME_STATUS.GRANTED
      ? [
          {
            label: 'Welcome credit',
            href: '#providers',
            micros: welcome.remaining,
          },
        ]
      : []),
    ...(enabled
      ? [{ label: 'Account credits', href: '#credits', micros: available }]
      : []),
  ];
}

export async function loadSessionModels(
  account: Pick<Summary, 'workspace' | 'buyer' | 'shared' | 'promotions'>,
  signal: AbortSignal,
  setModels: (value: Catalog) => void,
  setCredit: (value: Trial | undefined) => void,
) {
  const client = consoleClient(account.workspace);
  const models = await client
    .call(PATHS.availability, catalog, undefined, signal)
    .catch((): Catalog => ({
      data: [],
      connected: false,
      loginRequired: false,
      ...(account.buyer === false && { buyer: false }),
    }));
  if (signal.aborted) return;
  const shared = account.shared || models.shared;
  setModels(
    shared ? { ...models, shared: true, loginRequired: false } : models,
  );
  if (
    (shared && !sharedPromotions(account)) ||
    account.buyer === false ||
    models.buyer === false
  ) {
    setCredit(undefined);
    return;
  }
  const credit = await client
    .call(PATHS.trial, trial, undefined, signal)
    .catch(() => undefined);
  if (!signal.aborted) setCredit(credit);
}

function activeWelcome(credit?: Trial) {
  return (
    credit?.state === WELCOME_STATUS.GRANTED && (credit.remaining ?? 0) > 0
  );
}

export function sharedStatus(models: Catalog['data'], credit?: Trial) {
  const free = models.some((row) => row.funding === FUNDING.FREE);
  const welcome =
    activeWelcome(credit) &&
    models.some((row) => row.funding === FUNDING.WELCOME);
  const label = free
    ? 'Free models online'
    : welcome
      ? 'Welcome models online'
      : canClaim(credit)
        ? 'Welcome credit available'
        : 'No Gyblos models available';
  return { free, welcome, label };
}

export function sharedModels(data: Catalog['data'], credit?: Trial) {
  const granted = activeWelcome(credit);
  const available = data.filter(
    (model) =>
      model.owned_by !== PROVIDERS.MANAGED &&
      (granted || model.funding !== FUNDING.WELCOME),
  );
  return granted
    ? available.sort(
        (left, right) =>
          Number(right.funding === FUNDING.FREE) -
          Number(left.funding === FUNDING.FREE),
      )
    : available;
}

type Access = Pick<Key, 'managed' | 'external' | 'revoked'>;
export function firstScope(keys: Access[], models: Catalog['data']) {
  const managed = models.some((model) => model.funding === FUNDING.CREDITS);
  const byok = models.some((model) => model.funding === FUNDING.EXTERNAL);
  const active = keys.filter((key) => key.revoked === null);
  const ready =
    (managed && active.some((key) => key.managed)) ||
    (byok && active.some((key) => key.external));
  const scope =
    managed && byok
      ? 'credit spending or external provider access'
      : managed
        ? 'credit spending'
        : 'external provider access';
  const description =
    !managed && !byok
      ? 'Connect a provider to start using the gateway with your own key.'
      : ready
        ? 'Set GYBLOS_API_KEY to a key with ' +
          scope +
          '. This example lists available models without sending a prompt.'
        : 'Create an API key with ' + scope + ' to list the models it can use.';
  return { ready, description };
}

export function workspacePage(hash: string, creditsEnabled: boolean): Page {
  const value = hash.slice(1).split('/')[0];
  if (value === 'credits' && !creditsEnabled) return 'overview';
  return (
    Object.keys(PAGES).find((page): page is Page => page === value) ??
    'overview'
  );
}
export function keyDescription(
  buyer: boolean,
  {
    creditsEnabled,
    shared,
    promotions,
  }: Pick<Summary, 'creditsEnabled' | 'shared' | 'promotions'>,
) {
  if (shared && promotions)
    return 'After you claim welcome credit, all active keys share that balance on models marked Welcome credit. Free models, when available, use no credit. BYOK is optional.';
  if (shared)
    return 'New keys can use any available free models. Enable BYOK only for apps that need your connected providers.';
  if (buyer) return 'Create a separate key for each app or environment.';
  return creditsEnabled
    ? 'Credits let a key spend your balance on managed models. BYOK lets it use your connected providers.'
    : 'Enable external provider access (BYOK) to use your connected providers.';
}

export function keyAccess(
  key: Access,
  buyer = true,
  shared = false,
  credit?: Trial,
  models: Catalog['data'] = [],
) {
  if (key.revoked !== null) return 'Revoked';
  if (shared) {
    const { free, welcome } = sharedStatus(models, credit);
    if (free && welcome)
      return key.external ? 'Free + Welcome + BYOK' : 'Free + Welcome';
    if (free) return key.external ? 'Free + BYOK' : 'Free models';
    if (welcome) return key.external ? 'Welcome + BYOK' : 'Welcome credit';
    return key.external ? 'BYOK' : 'No Gyblos models';
  }
  if (key.managed) return key.external ? 'Credits + BYOK' : 'Credits';
  if (!buyer) return key.external ? 'BYOK' : 'No chat access';
  return key.external ? 'Gyblos + BYOK' : 'Gyblos only';
}
