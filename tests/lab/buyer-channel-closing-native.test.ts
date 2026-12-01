import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  parseBuyerApiKeysReply,
} from '@gyblos/protocol/buyer-api-keys';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { buyerClient } from '../support/session-product-client';
import { sessionProductHost } from '../support/session-product-host';

void test(
  'a channel closing without proven settlement after preflight is refused as unsent and releases its reservation',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const request = globalThis.fetch;
    const host = await sessionProductHost();
    t.after(host.close);
    const { ask, owner } = await buyerClient(host, request);
    const first = await ask(64);
    assert.equal(first.status, 200, await first.clone().text());
    const original = host.finance.observeChannel;
    let reads = 0;
    host.finance.observeChannel = async (...args) => {
      reads++;
      if (reads > 1) throw sessionFail(SESSION_CODES.UNVERIFIED);
      return original(...args);
    };
    await host.restartBuyer();
    const attempts = host.engine.attempts();
    const denied = await ask(64);
    assert.equal(denied.status, 400, await denied.clone().text());
    const reply = await denied.json();
    assert.equal(reply.error?.code, SESSION_CODES.STATUS_UNKNOWN);
    assert.equal(reply.error[BUYER_API.NEVER_SENT_FIELD], true);
    assert.equal(host.engine.attempts(), attempts);
    const status = parseBuyerApiKeysReply(
      await (
        await owner(new URL(BUYER_API_KEYS.PATH, host.buyer().url))
      ).json(),
    ).snapshot;
    assert.equal(status.blocked, false);
    assert.equal(status.keys[0]?.reservedAtomic, '0');
    assert.ok(
      reads > 1,
      'the refusal comes from a fresh pre-dispatch observation',
    );
  },
);
