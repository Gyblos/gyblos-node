import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { forget, receiveBrowser, receiveFacts } from '@gyblos/analytics/app';
import type { GatewayPorts } from '@gyblos/gateway/edge';
import worker from '@gyblos/gateway/worker';
import { EVENT } from '@gyblos/sdk-analytics';

import { createSqliteCreditsD1 } from './free-credits-d1';
import { asMap, setupConsole } from './gateway';

const consent = '/api/console/analytics/consent';
const device = '/api/console/device';
const login = '/api/auth/device';
const settings = { enabled: true };
const cookie = (response: Response, match: string) => {
  const value = response.headers
    .getSetCookie()
    .find((line) => line.includes(match))
    ?.split(';')[0];
  assert.ok(value, match);
  return value;
};
export function browserChoices(f: Awaited<ReturnType<typeof setupConsole>>) {
  const choices = new Map<string, string>();
  const visit = async () => {
    const reply = await f.request(consent, settings);
    assert.equal(reply.status, 200);
    assert.match(reply.headers.get('set-cookie') ?? '', /HttpOnly/i);
    const { revision } = await asMap(reply);
    assert.ok(typeof revision === 'string');
    const key = cookie(reply, '__Host-gyblos-stats=');
    choices.set(key, revision);
    return key;
  };
  return { visit, choices };
}
export async function journey(
  t: TestContext,
  custom: Partial<GatewayPorts> = {},
) {
  const pending: Promise<unknown>[] = [];
  const f = await setupConsole({
    ...custom,
    waitUntil: (task) => pending.push(task),
  });
  const db = createSqliteCreditsD1(
    new URL('../../apps/analytics/migrations/', import.meta.url),
  );
  t.after(() => {
    db.raw.close();
    f.db.raw.close();
  });
  const source = {
    ANALYTICS_DB: db,
    ANALYTICS_ENABLED: '1',
    ANALYTICS_ORIGIN: f.env.ORIGIN,
    ANALYTICS_LIMITER: { limit: async () => ({ success: true }) },
  };
  let outage = false;
  let lost = false;
  const envelopes: string[] = [];
  const bindings = {
    PRODUCT_ANALYTICS: '1',
    ANALYTICS_ACCOUNTS: '["7"]',
    ANALYTICS_LIMITER: source.ANALYTICS_LIMITER,
    ANALYTICS_EVENTS: {
      submit: async (
        body: string,
        origin: string,
        allowed: boolean,
        visit: string,
      ) => receiveBrowser(source, body, origin, allowed, Date.now(), visit),
    },
    ANALYTICS_FACTS: {
      submitBatch: async (body: string) => {
        envelopes.push(body);
        if (outage) throw Error('sink-canary');
        const ok = await receiveFacts(source, body, Date.now());
        return ok && !lost;
      },
      forget: async (ref: string) => !outage && forget(source, ref, Date.now()),
    },
  };
  const enable = (env = f.env) => Object.assign(env, bindings);
  const cron = async (env = f.env) =>
    worker.scheduled(
      { cron: '*/5 * * * *' },
      {
        ...env,
        HOSTS: { getByName: () => assert.fail() },
        ASSETS: { fetch: () => assert.fail() },
        LOGIN_LIMITER: source.ANALYTICS_LIMITER,
      },
    );
  const flush = async () => {
    while (pending.length) await Promise.all(pending.splice(0));
  };
  const { visit, choices } = browserChoices(f);
  const start = (
    token: string,
    login = 'pilot',
    revision = choices.get(token),
  ) => f.request(device, { login }, token, '', f.env.ORIGIN, '', revision);
  const signin = async (token: string, who = 'pilot') => {
    const challenge = await start(token, who);
    assert.equal(challenge.status, 200);
    await flush();
    const proof = challenge.headers
      .getSetCookie()
      .map((line) => line.split(';')[0])
      .join('; ');
    const answer = await f.request(login, {}, token + '; ' + proof);
    assert.equal(answer.status, 200);
    await flush();
    return token + '; ' + cookie(answer, 'session_token=');
  };
  const facts = () =>
    db.raw.prepare('SELECT * FROM analytics_facts ORDER BY occurred').all();
  return {
    ...f,
    source,
    dbAnalytics: db.raw,
    facts,
    visit,
    start,
    signin,
    enable,
    cron,
    flush,
    envelopes,
    setOutage: (value: boolean) => {
      outage = value;
    },
    lose: (value: boolean) => {
      lost = value;
    },
  };
}

export function webMeasurement() {
  return {
    PRODUCT_ANALYTICS: '1',
    ANALYTICS_ACCOUNTS: '["472"]',
    ANALYTICS_LIMITER: { limit: async () => ({ success: true }) },
    ANALYTICS_EVENTS: { submit: async () => true },
    ANALYTICS_FACTS: {
      submitBatch: async () => true,
      forget: async () => true,
    },
  };
}
