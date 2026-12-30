import assert from 'node:assert/strict';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { HTTP_STATUS, ROUTES } from '@gyblos/config';
import type { BatchPoolEntry } from '@gyblos/payments-upto/batch-session';
import { BUYER_API, type BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  parseBuyerApiKeysReply,
} from '@gyblos/protocol/buyer-api-keys';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { CLI_E2E } from './cli-e2e-constants';
import { cliE2eReply } from './cli-e2e-reply';
import { CLI_E2E_MODEL } from './cli-e2e-setup';

interface CliE2eBuyer {
  url: string;
  token: () => Promise<string>;
  pool: () => Promise<readonly BatchPoolEntry[]>;
}

async function authorized({ token }: CliE2eBuyer) {
  return {
    authorization: `${PAID_BUYER.authScheme} ${await token()}`,
    'content-type': 'application/json',
  };
}

async function policyMatch(
  { url }: CliE2eBuyer,
  headers: Awaited<ReturnType<typeof authorized>>,
) {
  const response = await fetch(url + BUYER_API.STATUS_PATH, { headers });
  const status: unknown = await response.json();
  assert.ok(
    typeof status === 'object' &&
      status !== null &&
      'policyId' in status &&
      typeof status.policyId === 'string',
  );
  return { 'if-match': `"${status.policyId}"` };
}

export function cliE2ePhase(rows: readonly BatchPoolEntry[], nodeId?: string) {
  const row = rows.find(
    (entry) =>
      entry.requestId !== null &&
      (nodeId === undefined || entry.terms.sellerNodeId === nodeId),
  );
  if (!row) return 'quote';
  return !row.stored ||
    row.stored.snapshot.state === SESSION_STATES.OPENING ||
    row.stored.openingPending
    ? 'opening'
    : 'chat';
}

async function stalled(
  error: unknown,
  buyer: CliE2eBuyer,
  answerMs: number,
  nodeId?: string,
): Promise<never> {
  if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
  const rows = await buyer.pool().catch(() => undefined);
  const phase = rows ? cliE2ePhase(rows, nodeId) : 'unknown';
  const deposits = rows?.map((row) => row.terms.depositAtomic).join(', ');
  throw new Error(
    `No answer in ${answerMs} ms, waiting in phase: ${phase} (deposits: ${rows ? deposits || 'none' : 'unknown'})`,
    { cause: error },
  );
}

export function cliE2eQuestions(
  buyer: CliE2eBuyer,
  answerMs: number = CLI_E2E.stepMs,
  model: string = CLI_E2E_MODEL,
) {
  async function post(
    content: string,
    choice: BuyerSellerChoice | undefined,
    stream: boolean,
    maxTokens = 16,
  ) {
    const headers = await authorized(buyer);
    return fetch(
      buyer.url + (choice ? BUYER_API.CHANNEL_CHAT_PATH : ROUTES.inference),
      {
        method: 'POST',
        signal: AbortSignal.timeout(answerMs),
        headers: {
          ...headers,
          ...(choice && (await policyMatch(buyer, headers))),
        },
        body: JSON.stringify({
          ...(choice && { [BUYER_API.SELLER_CHOICE_FIELD]: choice }),
          model,
          messages: [{ role: 'user', content }],
          max_tokens: maxTokens,
          stream,
        }),
      },
    );
  }
  return {
    async ask(content: string, choice?: BuyerSellerChoice, maxTokens = 16) {
      try {
        const response = await post(content, choice, false, maxTokens);
        return cliE2eReply({
          status: response.status,
          text: await response.text(),
        });
      } catch (error) {
        return stalled(error, buyer, answerMs, choice?.nodeId);
      }
    },
    async refusal(content: string, choice?: BuyerSellerChoice) {
      const response = await post(content, choice, false);
      const { error }: { error?: Record<string, unknown> } = JSON.parse(
        await response.text(),
      );
      assert.ok(error);
      return { status: response.status, error };
    },
    async readUntil(
      content: string,
      shown: string,
      choice?: BuyerSellerChoice,
    ) {
      const response = await post(content, choice, true);
      assert.equal(response.status, HTTP_STATUS.ok);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      while (!text.includes(shown)) {
        const { done, value } = await reader.read();
        assert.equal(done, false, text);
        text += decoder.decode(value, { stream: true });
      }
    },
    async prepare(choice: BuyerSellerChoice) {
      const headers = await authorized(buyer);
      const response = await fetch(buyer.url + BUYER_API.CHANNEL_PREPARE_PATH, {
        method: 'POST',
        signal: AbortSignal.timeout(CLI_E2E.stepMs),
        headers: { ...headers, ...(await policyMatch(buyer, headers)) },
        body: JSON.stringify(choice),
      });
      assert.equal(response.status, HTTP_STATUS.accepted);
    },
  };
}

export async function cliE2eApiKey(
  buyer: CliE2eBuyer,
  limitAtomic: string,
  answerMs?: number,
  model?: string,
) {
  const headers = await authorized(buyer);
  const path = buyer.url + BUYER_API_KEYS.PATH;
  const reply = await fetch(path, {
    method: 'POST',
    headers: { ...headers, ...(await policyMatch(buyer, headers)) },
    body: JSON.stringify({
      action: 'create',
      name: 'Synthetic tool',
      limitAtomic,
    }),
  });
  const { created } = parseBuyerApiKeysReply(await reply.json());
  assert.ok(created);
  const listed = async () => {
    const answer = await fetch(path, { headers });
    return parseBuyerApiKeysReply(await answer.json()).snapshot.keys[0];
  };
  return {
    ...cliE2eQuestions(
      { ...buyer, token: async () => created.secret },
      answerMs,
      model,
    ),
    secret: created.secret,
    listed,
  };
}
