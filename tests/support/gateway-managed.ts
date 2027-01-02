import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import type { GatewayPorts } from '@gyblos/gateway/edge';

import { asMap, sampleChat } from './gateway';
import { order, topupPath, withCard } from './gateway-credits';

export const chatPath = '/v1/chat/completions';
export const summaryPath = '/api/console/summary';
export const paidInput = {
  ...sampleChat,
  model: 'managed/first',
  max_tokens: 100,
};
export const merchantModel = {
  alias: 'first',
  model: sampleChat.model,
  inputAtomicPerMtok: '9450000',
  outputAtomicPerMtok: '18900000',
  maxInputTokens: 50000,
  maxOutputTokens: 4096,
};
export function listing(alias = 'first', seller = 'a'.repeat(64)) {
  return {
    seller,
    secret: randomBytes(32).toString('hex'),
    models: [{ ...merchantModel, alias }],
  };
}
export function paidReply() {
  return {
    id: 'chatcmpl-synthetic',
    object: 'chat.completion',
    model: sampleChat.model,
    created: 1,
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', content: 'response-canary' },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    gyblos_execution: 'paid',
    gyblos_payment: {
      verdict: 'approved',
      recorded: true,
      maxAtomic: '493366',
      expectedAtomic: '197',
      chargedAtomic: null,
      refundedAtomic: null,
      feeAtomic: null,
      sellerAtomic: null,
      session: {
        approvedAtomic: '197',
        cumulativeAtomic: '197',
        depositAtomic: '1000000',
      },
    },
  };
}
export async function managedGateway(
  t: TestContext,
  handle: (
    ...args: Parameters<GatewayPorts['bridge']>
  ) => Promise<Response> = async () => Response.json(paidReply()),
  metrics?: GatewayPorts['metrics'],
  waitUntil?: GatewayPorts['waitUntil'],
) {
  const calls: { id: string; body: unknown }[] = [];
  const f = await withCard(t, {
    metrics,
    waitUntil,
    bridge: async (account, cmd, data, signal) => {
      if (cmd === 'start')
        return Response.json({ userCode: 'ABCD-1234', expiresIn: 900 });
      if (cmd === 'poll') return Response.json({ accountId: account.id });
      if (cmd === 'models')
        return Response.json({
          models: [{ id: sampleChat.model, trial: false }],
        });
      if (!account.id.startsWith('managed-'))
        return Response.json({
          choices: [],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        });
      calls.push({ id: account.id, body: data });
      return handle(account, cmd, data, signal);
    },
  });
  const seller = listing();
  const other = listing('second', 'b'.repeat(64));
  const configure = (list: unknown) =>
    Object.assign(f.env, { MANAGED_BUYERS: JSON.stringify(list) });
  configure([seller, other]);
  const issue = async (managed?: boolean, session = f.cookie, limit = 99) => {
    const response = await f.request(
      '/api/console/keys',
      { name: 'Synthetic', limit, external: false, managed },
      session,
    );
    assert.equal(response.status, 201);
    const item = await asMap(response);
    assert.ok(typeof item.secret === 'string' && typeof item.id === 'string');
    return { secret: item.secret, id: item.id };
  };
  const post = (
    key: string,
    data: unknown = paidInput,
    headers: Record<string, string> = {},
  ) =>
    f.app.request(
      f.env.API_ORIGIN + chatPath,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + key,
          ...headers,
        },
        body: JSON.stringify(data),
      },
      f.env,
    );
  const spend = async () => (await issue(true)).secret;
  const summary = async () =>
    asMap(await f.request(summaryPath, undefined, f.cookie));
  const entries = async (session = f.cookie) => {
    const { entries } = await f.balance(session);
    assert.ok(Array.isArray(entries));
    return entries.filter(record);
  };
  return {
    ...f,
    calls,
    seller,
    other,
    configure,
    issue,
    spend,
    post,
    summary,
    entries,
  };
}

export async function guestAccount(
  f: Awaited<ReturnType<typeof managedGateway>>,
) {
  const guest = await f.session('guest');
  Object.assign(f.checkout, {
    id: 'cs_' + randomUUID(),
    payment_intent: 'pi_' + randomUUID(),
    payment_status: 'unpaid',
    status: 'open',
  });
  assert.equal((await f.request(topupPath, order(101), guest)).status, 200);
  f.markPaid();
  assert.equal((await f.webhook()).status, 200);
  return guest;
}
