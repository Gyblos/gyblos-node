// The real local HTTP boundary uses synthetic verified outcomes and an in-memory permission journal.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHAT_ROUTES, FREE_BUYER } from '@gyblos/buyer/constants';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { ROUTES } from '@gyblos/config';
import {
  desktopBuyerFailure,
  DesktopBuyerFailure,
} from '@gyblos/desktop/buyer-error';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { BUYER_API, parseBuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_CODES,
  BuyerApiKeyError,
  parseBuyerApiKeysReply,
} from '@gyblos/protocol/buyer-api-keys';
import { ENGINE_DONE_REASONS, MODEL_IDS } from '@gyblos/protocol/constants';

import { operatorFetch } from './support/buyer-http-auth';
import { events, host, MODEL } from './support/buyer-responses';

async function fixture() {
  const scope = {
    network: 'synthetic-network',
    mint: '1'.repeat(32),
    payer: '2'.repeat(32),
  };
  let state: string | undefined;
  const keys = await createBuyerApiKeys({
    scope,
    files: {
      read: async () => state,
      write: async (text) => {
        state = text;
      },
    },
  });
  let calls = 0;
  let uncertain = false;
  const host = await startFreeBuyerHttp(
    async (_input, _signal, _delta, _model, permission) => {
      await permission?.reserve({
        maxAtomic: '60',
        requestId: 'synthetic',
        requestDigest: 'a'.repeat(64),
        sellerNodeId: 'b'.repeat(64),
      });
      calls += 1;
      const charged = calls === 1 ? '40' : '60';
      return {
        text: 'synthetic answer',
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
        payment: {
          verdict: SESSION_VERDICTS.APPROVED,
          maxAtomic: '60',
          expectedAtomic: uncertain ? '39' : charged,
          chargedAtomic: null,
          sellerAtomic: null,
          feeAtomic: null,
          refundedAtomic: null,
          recorded: true,
          session: {
            approvedAtomic: charged,
            cumulativeAtomic: charged,
            depositAtomic: '100',
          },
        },
      };
    },
    {
      selection: {
        modelId: MODEL_IDS.QWEN3_0_6B,
        variant: null,
        quantization: null,
      },
      maxTokens: 128,
    },
    {
      port: 0,
      token: 'synthetic-owner-key',
      desktopPolicy: { ...scope, maxAtomic: '60' },
      apiKeys: keys,
    },
  );
  const owner = { authorization: 'Bearer synthetic-owner-key' };
  const response = await fetch(new URL(BUYER_API.STATUS_PATH, host.url), {
    headers: owner,
  });
  const policy = parseBuyerApiPolicy(await response.json());
  return {
    keys,
    host,
    owner,
    policy,
    calls: () => calls,
    uncertain: () => {
      uncertain = true;
    },
  };
}
const body = JSON.stringify({
  model: MODEL_IDS.QWEN3_0_6B,
  messages: [{ role: 'user', content: 'synthetic' }],
  max_tokens: 128,
});
void test('a delegated key cannot read the owner policy status', async () => {
  const f = await fixture();
  const url = new URL(BUYER_API_KEYS.PATH, f.host.url);
  try {
    const created = parseBuyerApiKeysReply(
      await (
        await fetch(url, {
          method: 'POST',
          headers: {
            ...f.owner,
            'content-type': 'application/json',
            'if-match': '"' + f.policy.policyId + '"',
          },
          body: JSON.stringify({
            action: 'create',
            name: 'Coding tools',
            limitAtomic: '100',
          }),
        })
      ).json(),
    ).created;
    assert.ok(created);
    const delegated = await fetch(new URL(BUYER_API.STATUS_PATH, f.host.url), {
      headers: { authorization: 'Bearer ' + created.secret },
    });
    assert.equal(delegated.status, 403);
  } finally {
    await f.host.close();
  }
});

void test('app-created USDC keys share their cap across formats and cannot access owner management', async () => {
  const f = await fixture();
  const url = new URL(BUYER_API_KEYS.PATH, f.host.url);
  try {
    const createdResponse = await fetch(url, {
      method: 'POST',
      headers: {
        ...f.owner,
        'content-type': 'application/json',
        'if-match': '"' + f.policy.policyId + '"',
      },
      body: JSON.stringify({
        action: 'create',
        name: 'Coding tools',
        limitAtomic: '100',
      }),
    });
    assert.equal(createdResponse.status, 200);
    const created = parseBuyerApiKeysReply(
      await createdResponse.json(),
    ).created;
    assert.ok(created);
    const headers = {
      authorization: 'Bearer ' + created.secret,
      'content-type': 'application/json',
    };
    assert.equal(
      (
        await fetch(f.host.url + '?client=one', {
          method: 'POST',
          headers,
          body,
        })
      ).status,
      200,
    );
    const anthropic = await fetch(
      new URL('/v1/messages?client=two', f.host.url),
      {
        method: 'POST',
        headers: {
          'x-api-key': created.secret,
          'content-type': 'application/json',
        },
        body,
      },
    );
    assert.equal(anthropic.status, 200, await anthropic.text());
    const denied = await fetch(new URL(BUYER_API.CHAT_PATH, f.host.url), {
      method: 'POST',
      headers: { ...headers, 'if-match': '"' + f.policy.policyId + '"' },
      body,
    });
    assert.equal(denied.status, 400);
    assert.match(await denied.text(), /BUYER_KEY_LIMIT_REACHED/);
    assert.equal(denied.headers.get('x-should-retry'), 'false');
    assert.equal(f.calls(), 2);
    assert.equal(
      (await fetch(new URL('/v1/models', f.host.url), { headers })).status,
      200,
    );
    assert.equal((await fetch(url, { headers })).status, 403);
    assert.equal(
      (
        await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action: 'create',
            name: 'Bypass',
            limitAtomic: '1000',
          }),
        })
      ).status,
      403,
    );
    assert.equal((await f.keys.snapshot()).keys[0]?.spentAtomic, '100');
  } finally {
    await f.host.close();
    await f.keys.close();
  }
});
void test('conflicting credentials and browser origins cannot authorize delegated or owner requests', async () => {
  const f = await fixture();
  try {
    const key = await f.keys.create('Synthetic', '100');
    const duplicate = await fetch(f.host.url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key.secret,
        'x-api-key': key.secret,
        'content-type': 'application/json',
      },
      body,
    });
    assert.equal(duplicate.status, 200);
    assert.equal(f.calls(), 1);
    for (const headers of [
      { ...f.owner, 'x-api-key': key.secret },
      {
        authorization: 'Bearer ' + key.secret,
        'x-api-key': 'synthetic-owner-key',
      },
    ])
      assert.equal(
        (
          await fetch(f.host.url, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body,
          })
        ).status,
        401,
      );
    assert.equal(
      (
        await fetch(new URL(BUYER_API_KEYS.PATH, f.host.url), {
          headers: { ...f.owner, origin: 'https://example.com' },
        })
      ).status,
      403,
    );
    assert.equal(f.calls(), 1);
  } finally {
    await f.host.close();
    await f.keys.close();
  }
});
void test('an uncertain delegated payment blocks operator Chat and new grants without clearing the reservation', async () => {
  const f = await fixture();
  try {
    const key = await f.keys.create('Synthetic', '100');
    f.uncertain();
    const dispatched = await fetch(f.host.url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key.secret,
        'content-type': 'application/json',
      },
      body,
    });
    assert.equal(dispatched.status, 503);
    const result = await dispatched.json();
    assert.equal(result.error.code, BUYER_KEY_CODES.REVIEW);
    const dispatchedFailure = desktopBuyerFailure(result.error, f.policy);
    assert.ok(dispatchedFailure instanceof DesktopBuyerFailure);
    assert.equal(dispatchedFailure.neverSent, false);
    const root = await fetch(f.host.url, {
      method: 'POST',
      headers: { ...f.owner, 'content-type': 'application/json' },
      body,
    });
    const responses = await fetch(new URL(CHAT_ROUTES.responses, f.host.url), {
      method: 'POST',
      headers: { ...f.owner, 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL_IDS.QWEN3_0_6B, input: 'synthetic' }),
    });
    assert.deepEqual(
      [
        root.status,
        root.headers.get(FREE_BUYER.noRetryHeader),
        responses.status,
        responses.headers.get(FREE_BUYER.noRetryHeader),
      ],
      [503, 'false', 400, 'false'],
    );
    const refused = await responses.json();
    assert.equal(refused.error.code, BUYER_KEY_CODES.REVIEW);
    assert.equal(refused.error[BUYER_API.NEVER_SENT_FIELD], true);
    const rejection = await root.json();
    assert.equal(rejection.error.code, BUYER_KEY_CODES.REVIEW);
    const failure = desktopBuyerFailure(rejection.error, f.policy);
    assert.ok(failure instanceof DesktopBuyerFailure);
    assert.equal(failure.neverSent, true);
    assert.equal(f.calls(), 1);
    assert.equal((await f.keys.snapshot()).keys[0]?.reservedAtomic, '60');
    await assert.rejects(
      f.keys.create('Replacement', '100'),
      /BUYER_KEY_NEEDS_REVIEW/,
    );
  } finally {
    await f.host.close();
    await f.keys.close();
  }
});

void test('the three APIs keep the HTTP stream status and expose the key review in their terminal event', async () => {
  let started = false;
  const server = await host(async (delta) => {
    if (started) await delta('partial');
    throw new BuyerApiKeyError(BUYER_KEY_CODES.REVIEW);
  }, []);
  try {
    for (const sendDelta of [false, true]) {
      started = sendDelta;
      for (const path of [
        ROUTES.inference,
        CHAT_ROUTES.messages,
        CHAT_ROUTES.responses,
      ]) {
        const responses = path === CHAT_ROUTES.responses;
        const response = await operatorFetch(new URL(path, server.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: MODEL,
            stream: true,
            ...(responses
              ? { input: 'synthetic' }
              : {
                  messages: [{ role: 'user', content: 'synthetic' }],
                  max_tokens: 32,
                }),
          }),
        });
        assert.equal(response.headers.get(FREE_BUYER.noRetryHeader), 'false');
        if (!started) {
          assert.equal(response.status, responses ? 400 : 503);
          const body = await response.json();
          assert.equal(
            responses
              ? body.error[BUYER_API.ERROR_CODE_FIELD]
              : body.error.code,
            BUYER_KEY_CODES.REVIEW,
          );
          continue;
        }
        assert.equal(response.status, 200);
        assert.match(
          response.headers.get('content-type') ?? '',
          /text\/event-stream/,
        );
        const stream = await response.text();
        const frames = stream.split(/\r?\n\r?\n/);
        assert.equal(
          frames.pop(),
          '',
          'The terminal SSE frame must end with a blank line',
        );
        const terminal = frames.at(-1);
        assert.ok(terminal);
        const names = terminal
          .split(/\r?\n/)
          .filter((line) => line.startsWith('event:'));
        const event = events(terminal)[0];
        if (responses) {
          assert.deepEqual(names, ['event: response.failed']);
          assert.equal(event.type, 'response.failed');
          assert.equal(
            event.response.error[BUYER_API.ERROR_CODE_FIELD],
            BUYER_KEY_CODES.REVIEW,
          );
        } else {
          if (path === CHAT_ROUTES.messages) {
            assert.deepEqual(names, ['event: error']);
            assert.equal(event.type, 'error');
          } else assert.deepEqual(names, []);
          assert.equal(event.error.code, BUYER_KEY_CODES.REVIEW);
        }
      }
    }
  } finally {
    await server.close();
  }
});

void test('a delegated key on a chat route keeps the policy binding', async () => {
  const f = await fixture();
  try {
    const created = parseBuyerApiKeysReply(
      await (
        await fetch(new URL(BUYER_API_KEYS.PATH, f.host.url), {
          method: 'POST',
          headers: {
            ...f.owner,
            'content-type': 'application/json',
            'if-match': '"' + f.policy.policyId + '"',
          },
          body: JSON.stringify({
            action: 'create',
            name: 'Coding tools',
            limitAtomic: '100',
          }),
        })
      ).json(),
    ).created;
    assert.ok(created);
    const headers = {
      authorization: 'Bearer ' + created.secret,
      'content-type': 'application/json',
    };
    const chat = new URL(BUYER_API.CHAT_PATH, f.host.url);
    const stale = await fetch(chat, {
      method: 'POST',
      headers: { ...headers, 'if-match': '"stale-policy"' },
      body,
    });
    assert.equal(stale.status, BUYER_API.POLICY_CHANGED_STATUS);
    const unbound = await fetch(chat, { method: 'POST', headers, body });
    assert.equal(unbound.status, BUYER_API.POLICY_CHANGED_STATUS);
    assert.equal(f.calls(), 0);
  } finally {
    await f.host.close();
  }
});
