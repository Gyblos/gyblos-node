import { isAddress } from '@solana/kit';

import { MAINNET_USDC } from '@gyblos/config/network';

import {
  CREDITS,
  ERRORS,
  FUNDING,
  LIMITS,
  METHODS,
  PATHS,
  PROVIDERS,
  SSE,
  STATUS,
  type Method,
} from '../constants';
import {
  isExternal,
  limitedText,
  parseJson,
  record,
  selectModel,
} from '../contract';
import { usage, type Counts } from '../usage';
import { LANGUAGES, PAGES, UI, type Language, type Page } from './constants';
import {
  consoleClient,
  ServiceError,
  type Catalog,
  type Day,
  type Key,
  type Topup,
} from './data';

export function chatControls({
  available,
  busy,
  draft,
  error,
  messageCount,
}: {
  available: boolean;
  busy: boolean;
  draft: string;
  error: string;
  messageCount: number;
}) {
  const canReset = !!(messageCount || draft || error);
  return {
    canReset,
    canSend: available && !busy,
    showComposer: available || busy || canReset,
  };
}

export function calendar(now: number, records: Day[], length: number) {
  const latest = now - (now % LIMITS.day);
  const days = new Map(records.map((row) => [row.day, row]));
  return Array.from({ length }, (_, index) => {
    const day = latest - (length - index - 1) * LIMITS.day;
    return (
      days.get(day) ?? {
        day,
        total: 0,
        success: 0,
        input: 0,
        output: 0,
        metered: 0,
        latency: null,
        ttft: null,
      }
    );
  });
}
export function measures(days: Day[]) {
  const sum = (key: keyof Day) =>
    days.reduce((count, row) => count + (row[key] ?? 0), 0);
  const input = sum('input');
  const output = sum('output');
  const metered = sum('metered');
  const total = sum('total');
  return {
    total,
    success: sum('success'),
    input,
    output,
    metered,
    tokens: total && !metered ? null : input + output,
  };
}
export function firstRequest(origin: string, models?: Catalog['data']) {
  const model = models?.find(
    (row) => row.owned_by === PROVIDERS.GYBLOS && row.funding === FUNDING.FREE,
  )?.id;
  return model
    ? example(origin, model)
    : 'curl ' +
        origin +
        '/v1/models -H "Authorization: Bearer $GYBLOS_API_KEY"';
}
export function example(
  origin: string,
  id: string,
  language: Language = LANGUAGES.SHELL,
) {
  selectModel(id);
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    url.protocol !== 'https:' ||
    !/^[A-Za-z0-9.-]+$/.test(url.hostname)
  )
    throw Error(ERRORS.BAD);
  const model = JSON.stringify(id);
  const base = JSON.stringify(origin + '/v1');
  if (language === LANGUAGES.PYTHON)
    return [
      'import os',
      'from openai import OpenAI',
      '',
      'client = OpenAI(',
      '    base_url=' + base + ',',
      '    api_key=os.environ["GYBLOS_API_KEY"],',
      '    max_retries=0,',
      ')',
      'reply = client.chat.completions.create(',
      '    model=' + model + ',',
      '    messages=[{"role": "user", "content": "Hello!"}],',
      ')',
      'print(reply.choices[0].message.content)',
    ].join('\n');
  if (language === LANGUAGES.TYPESCRIPT)
    return [
      'import OpenAI from "openai";',
      '',
      'const client = new OpenAI({',
      '  baseURL: ' + base + ',',
      '  apiKey: process.env.GYBLOS_API_KEY,',
      '  maxRetries: 0,',
      '});',
      'const reply = await client.chat.completions.create({',
      '  model: ' + model + ',',
      '  messages: [{role: "user", content: "Hello!"}],',
      '});',
      'console.log(reply.choices[0]?.message.content);',
    ].join('\n');
  const body = [
    '{',
    '    "model": ' + model + ',',
    '    "messages": [{"role":"user","content":"Hello!"}]',
    '  }',
  ].join('\n');
  return [
    'curl ' + origin + '/v1/chat/completions',
    '  -H "Authorization: Bearer $GYBLOS_API_KEY"',
    '  -H "Content-Type: application/json"',
    "  -d '" + body + "'",
  ].join(' \\\n');
}
function interrupted(): never {
  throw new ServiceError(STATUS.PROVIDER, ERRORS.UPSTREAM);
}
function accept(frame: unknown, append: (delta: string) => void) {
  if (!record(frame) || frame.error) return interrupted();
  const choice: unknown = Array.isArray(frame.choices)
    ? frame.choices[0]
    : undefined;
  const part = record(choice) ? (choice.delta ?? choice.message) : undefined;
  if (record(part) && typeof part.content === 'string') append(part.content);
  return usage(frame);
}
export async function readChat(
  response: Response,
  append: (delta: string) => void,
) {
  if (!response.headers.get('content-type')?.startsWith(SSE))
    return accept(
      parseJson(await limitedText(response, LIMITS.answer)),
      append,
    );
  const reader = response.body?.getReader();
  if (!reader) return interrupted();
  const decoder = new TextDecoder();
  let pending = '';
  let counts: Counts | null = null;
  let ended = false;
  try {
    while (true) {
      const chunk = await reader.read();
      pending += decoder.decode(chunk.value, { stream: !chunk.done });
      const lines = pending.split('\n');
      pending = chunk.done ? '' : (lines.pop() ?? '');
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice('data:'.length).trim();
        if (data === '[DONE]') {
          ended = true;
          continue;
        }
        if (data) counts = accept(parseJson(data), append) ?? counts;
      }
      if (chunk.done) break;
    }
    if (!ended) return interrupted();
    return counts;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export function workspacePage(hash: string, creditsEnabled: boolean): Page {
  const value = hash.slice(1).split('/')[0];
  if (value === 'credits' && !creditsEnabled) return 'overview';
  return (
    Object.keys(PAGES).find((page): page is Page => page === value) ??
    'overview'
  );
}
export function keyAccess(key: Pick<Key, 'managed' | 'external' | 'revoked'>) {
  if (key.revoked !== null) return 'Revoked';
  if (key.managed) return key.external ? 'Credits + BYOK' : 'Credits';
  return key.external ? 'Gyblos + BYOK' : 'Gyblos only';
}
export function topupMethod(methods: Method[], selected?: Method) {
  return methods.find((method) => method === selected) ?? methods[0];
}
export function topupCents(text: string) {
  const parsed = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!parsed) return null;
  const cents =
    Number(parsed[1]) * CREDITS.centsPerDollar +
    Number((parsed[2] ?? '').padEnd(UI.decimals, '0'));
  return cents >= CREDITS.minCents && cents <= CREDITS.maxCents ? cents : null;
}
export function creditAmount(micros: number) {
  const units = BigInt(micros);
  const dollars = units / BigInt(UI.micros);
  const fractional = (units % BigInt(UI.micros))
    .toString()
    .padStart(CREDITS.digits, '0')
    .replace(/0+$/, '')
    .padEnd(UI.decimals, '0');
  return '$' + dollars.toLocaleString('en-US') + '.' + fractional;
}
export type PaymentOrder = Pick<Topup, 'id' | 'method' | 'cents'>;
function nativeLink(url: URL, cents: number) {
  const query = url.searchParams;
  const reference = query.get('reference');
  const fields = ['amount', 'reference', 'spl-token', 'label'];
  return (
    url.protocol === 'solana:' &&
    !url.host &&
    !url.hash &&
    isAddress(url.pathname) &&
    query.size === fields.length &&
    fields.every((key) => query.has(key)) &&
    query.get('label') === 'Gyblos' &&
    query.get('amount') ===
      (cents / CREDITS.centsPerDollar).toFixed(UI.decimals) &&
    query.get('spl-token') === MAINNET_USDC &&
    !!reference &&
    isAddress(reference)
  );
}
export function paymentLink(order: PaymentOrder, value: unknown) {
  if (!record(value) || value.id !== order.id) throw Error(ERRORS.BAD);
  if (value.credited === true) return null;
  if (value.method !== order.method || value.cents !== order.cents)
    throw Error(ERRORS.BAD);
  const card = order.method === METHODS.CARD;
  const href = card ? value.checkoutUrl : value.solanaUrl;
  if (typeof href !== 'string') throw Error(ERRORS.BAD);
  const url = new URL(href);
  if (
    url.username ||
    url.password ||
    (card
      ? url.protocol !== 'https:' || url.origin !== CREDITS.cardOrigin
      : !nativeLink(url, order.cents))
  )
    throw Error(ERRORS.BAD);
  return url.href;
}
export function paymentQr(order: PaymentOrder, href: string) {
  if (
    order.method !== METHODS.USDC ||
    !URL.canParse(href) ||
    !nativeLink(new URL(href), order.cents)
  )
    return null;
  return {
    value: href,
    size: UI.paymentQrSize,
    marginSize: UI.paymentQrMargin,
    title:
      'Scan to pay ' +
      (order.cents / CREDITS.centsPerDollar).toFixed(UI.decimals) +
      ' USDC on Solana',
  };
}
type OfferedModel = Catalog['data'][number];
type PricedModel = OfferedModel & {
  inputMicrosPerMillion: number;
  outputMicrosPerMillion: number;
  maxChargeMicros: number;
};
export function outputLimit(model: OfferedModel) {
  return priced(model)
    ? Math.min(
        LIMITS.defaultTokens,
        model.maxOutputTokens ?? LIMITS.defaultTokens,
      )
    : UI.responseLimit;
}
export function priced(model: OfferedModel): model is PricedModel {
  const {
    inputMicrosPerMillion: input,
    outputMicrosPerMillion: output,
    maxChargeMicros: limit,
  } = model;
  return (
    model.owned_by === PROVIDERS.MANAGED &&
    model.funding === FUNDING.CREDITS &&
    typeof input === 'number' &&
    Number.isSafeInteger(input) &&
    input >= 0 &&
    typeof output === 'number' &&
    Number.isSafeInteger(output) &&
    output >= 0 &&
    (input > 0 || output > 0) &&
    typeof limit === 'number' &&
    Number.isSafeInteger(limit) &&
    limit > 0
  );
}
export function spendAllowed(model: OfferedModel, approved?: OfferedModel) {
  if (
    approved &&
    (model.id !== approved.id ||
      model.owned_by !== approved.owned_by ||
      model.funding !== approved.funding)
  )
    return false;
  if (model.owned_by === PROVIDERS.GYBLOS)
    return model.funding === FUNDING.FREE || model.funding === FUNDING.WELCOME;
  if (!approved) return false;
  if (isExternal(model.owned_by)) return model.funding === FUNDING.EXTERNAL;
  return (
    priced(model) &&
    model.maxInputTokens === approved.maxInputTokens &&
    model.maxOutputTokens === approved.maxOutputTokens &&
    model.maxChargeMicros === approved.maxChargeMicros &&
    model.inputMicrosPerMillion === approved.inputMicrosPerMillion &&
    model.outputMicrosPerMillion === approved.outputMicrosPerMillion
  );
}

function validModel(model: OfferedModel) {
  try {
    return selectModel(model.id).provider === model.owned_by;
  } catch {
    return false;
  }
}
export function visibleCatalog(catalog: Catalog, enabled: boolean): Catalog {
  const data = catalog.data.filter(
    (model) =>
      (enabled || model.owned_by !== PROVIDERS.MANAGED) &&
      validModel(model) &&
      spendAllowed(model, model),
  );
  return { ...catalog, data };
}
export async function playgroundRequest(
  workspace: string,
  messages: readonly { role: string; content: string }[],
  model: OfferedModel,
  signal: AbortSignal,
  approved?: OfferedModel,
) {
  if (!workspace || !validModel(model) || !spendAllowed(model, approved))
    throw new ServiceError(STATUS.FORBIDDEN, ERRORS.DENIED);
  return consoleClient(workspace).send(
    PATHS.play,
    {
      messages,
      model: model.id,
      stream: true,
      max_tokens: outputLimit(model),
    },
    signal,
    priced(model) ? model.maxChargeMicros : undefined,
  );
}
