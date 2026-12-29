import { ERRORS, FUNDING, GITHUB_WEB, PATHS } from '../constants';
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
  if (!web && !device) throw Error(ERRORS.CONFIG);
  return {
    github: web,
    device,
    multiple: config.multiple,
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

export async function loadSessionModels(
  account: Pick<Summary, 'workspace' | 'buyer'>,
  signal: AbortSignal,
  setModels: (value: Catalog) => void,
  setCredit: (value: Trial | undefined) => void,
) {
  const client = consoleClient(account.workspace);
  const models = await client
    .call(PATHS.availability, catalog, undefined, signal)
    .catch(() => ({
      data: [],
      connected: false,
      loginRequired: false,
      buyer: account.buyer,
    }));
  if (signal.aborted) return;
  setModels(models);
  if (account.buyer === false || models.buyer === false) {
    setCredit(undefined);
    return;
  }
  const credit = await client
    .call(PATHS.trial, trial, undefined, signal)
    .catch(() => undefined);
  if (!signal.aborted) setCredit(credit);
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
export function keyDescription(buyer: boolean, credits?: boolean) {
  if (buyer) return 'Create a separate key for each app or environment.';
  return credits
    ? 'Credits let a key spend your balance on managed models. BYOK lets it use your connected providers.'
    : 'Enable external provider access (BYOK) to use your connected providers.';
}

export function keyAccess(key: Access, buyer = true) {
  if (key.revoked !== null) return 'Revoked';
  if (key.managed) return key.external ? 'Credits + BYOK' : 'Credits';
  if (!buyer) return key.external ? 'BYOK' : 'No chat access';
  return key.external ? 'Gyblos + BYOK' : 'Gyblos only';
}
