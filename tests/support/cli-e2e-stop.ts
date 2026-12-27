import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';
import { BUYER_API, parseBuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  parseBuyerApiKeysReply,
} from '@gyblos/protocol/buyer-api-keys';

import { CHAT_ROOMY_CEILINGS } from './cli-e2e-chat';
import { CLI_E2E } from './cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from './cli-e2e-host';
import { CONTRACT_TEXT } from './engine-contract';
import { chunk, contractCompletion, HEADERS } from './fake-openai';
import { NATIVE_CAPABILITY } from './native-runtime';

const ANSWER = CONTRACT_TEXT.join('');
export const PARTIAL = 'partial answer';
export const ROUND_TRIP_MS = 150;
const MAX_TOKENS = 16;
export const READ_MS = 60_000;
export const STOP_OPTIONS = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};

export function engineThatStalls() {
  let stalling = false;
  const open = new Set<ServerResponse>();
  return {
    stall: (value: boolean) => {
      stalling = value;
    },
    finish: () => {
      for (const response of open)
        contractCompletion('ok')(
          Object.assign(response, { writeHead: () => response }),
        );
    },
    completion: (response: ServerResponse) => {
      if (!stalling) {
        contractCompletion('ok')(response);
        return;
      }
      open.add(response);
      response.once('close', () => open.delete(response));
      response.writeHead(200, {
        ...HEADERS,
        'content-type': 'text/event-stream',
      });
      response.write(chunk(PARTIAL));
    },
  };
}

export type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

export interface Ask {
  secret?: string;
  route?: string;
  body?: object;
}

export async function stream(
  buyer: Buyer,
  content: string,
  signal: AbortSignal,
  { secret, route = ROUTES.inference, body = {} }: Ask = {},
) {
  const response = await fetch(buyer.url + route, {
    method: 'POST',
    signal,
    headers: {
      authorization: `${PAID_BUYER.authScheme} ${secret ?? (await buyer.token())}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: CLI_E2E_MODEL,
      messages: [{ role: 'user', content }],
      max_tokens: MAX_TOKENS,
      stream: true,
      ...body,
    }),
  });
  assert.equal(response.status, 200, await failureOf(response));
  const reader = response
    .body!.pipeThrough(new TextDecoderStream())
    .getReader();
  let text = '';
  const more = async () => {
    const part = await reader.read();
    text += part.value ?? '';
    return !part.done;
  };
  while (!text.includes(PARTIAL) && !text.includes(CONTRACT_TEXT[0]))
    assert.ok(await more(), text);
  return {
    async rest() {
      while (await more());
      return text;
    },
  };
}

const failureOf = (response: Response) =>
  response.ok ? Promise.resolve(undefined) : response.clone().text();

export async function prepared(
  extra: Record<string, string> = {},
  root?: string,
  roomy = false,
) {
  const host = await cliE2eHost(extra, root);
  const engine = engineThatStalls();
  const seller = await host.seller(
    CLI_E2E_OFFERS.PAID,
    CLI_E2E_PRICES.LOW,
    undefined,
    engine.completion,
  );
  const buyer = await host.buyer([seller], (config) => {
    if (roomy) Object.assign(config.request, CHAT_ROOMY_CEILINGS);
  });
  const paid = async () => {
    const rows = await buyer.pool();
    assert.equal(rows.length, 1);
    return BigInt(rows[0]!.stored!.snapshot.cumulativeAtomic);
  };
  return { host, engine, seller, buyer, paid };
}

export const answered = (reply: Awaited<ReturnType<Buyer['ask']>>) =>
  assert.deepEqual(
    [reply.status, reply.error, reply.content],
    [200, undefined, ANSWER],
  );

const TOOL = {
  name: 'shell',
  description: 'Runs a command',
  parameters: { type: 'object', properties: { command: { type: 'string' } } },
};
export const APIS: [string, (content: string) => Ask][] = [
  [
    'Chat Completions',
    () => ({ body: { tools: [{ type: 'function', function: TOOL }] } }),
  ],
  [
    'Messages',
    () => ({
      route: '/v1/messages',
      body: {
        tools: [
          {
            name: TOOL.name,
            description: TOOL.description,
            input_schema: TOOL.parameters,
          },
        ],
      },
    }),
  ],
  [
    'Responses',
    (content) => ({
      route: '/v1/responses',
      body: {
        messages: undefined,
        max_tokens: undefined,
        input: content,
        max_output_tokens: MAX_TOKENS,
        store: false,
        tools: [{ type: 'function', ...TOOL }],
      },
    }),
  ],
];

export async function delegatedKey(buyer: Buyer) {
  const owner = async (path: string, init?: RequestInit) => {
    const response = await fetch(buyer.url + path, {
      ...init,
      headers: {
        ...init?.headers,
        authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
      },
    });
    assert.equal(response.status, 200, await failureOf(response));
    return response.json();
  };
  const policy = parseBuyerApiPolicy(await owner(BUYER_API.STATUS_PATH));
  const { created } = parseBuyerApiKeysReply(
    await owner(BUYER_API_KEYS.PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'if-match': `"${policy.policyId}"`,
      },
      body: JSON.stringify({
        action: 'create',
        name: 'Agent',
        limitAtomic: '1000000',
      }),
    }),
  );
  assert.ok(created);
  return {
    secret: created.secret,
    async usage() {
      const { snapshot } = parseBuyerApiKeysReply(
        await owner(BUYER_API_KEYS.PATH),
      );
      assert.equal(snapshot.blocked, false);
      const [key] = snapshot.keys;
      return [key?.spentAtomic, key?.reservedAtomic];
    },
  };
}
