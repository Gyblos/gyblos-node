// Temporary homes and loopback only: the Desktop "Ask me" confirmation allows exactly one same-seller replacement.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { replacementConfirmedFor } from '@gyblos/buyer/channel-eligibility';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import type { RoutedModel } from '@gyblos/buyer/model-routes';
import { desktopPermissions } from '@gyblos/buyer/session-manager';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { policy, token } from './support/desktop-paid-chat';

async function temporaryHome(t: TestContext) {
  const previous = process.env.GYBLOS_HOME;
  const home = await mkdtemp(join(tmpdir(), 'gyb-confirm-'));
  process.env.GYBLOS_HOME = home;
  t.after(async () => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
}

void test('the managed chat routes carry a replacement confirmation only beside an opening intent', async (t) => {
  await temporaryHome(t);
  const selection = {
    modelId: policy.model,
    variant: null,
    quantization: null,
  };
  const routes: (RoutedModel | undefined)[] = [];
  const host = await startFreeBuyerHttp(
    async (_input, _signal, _delta, model) => {
      routes.push(model);
      return {
        text: 'ok',
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
    { selection, maxTokens: 32, sellerChoice: true, paidAuto: true },
    { port: 0, token, desktopPolicy: policy },
  );
  t.after(host.close);
  const headers = {
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
  };
  const { policyId } = await (
    await fetch(new URL(BUYER_API.STATUS_PATH, host.url), { headers })
  ).json();
  const seller = {
    ...selection,
    owner: policy.payer,
    nodeId: 'a'.repeat(64),
    contextTokens: 2048,
    inputAtomicPerMtok: '30',
    outputAtomicPerMtok: '90',
    expiresAt: Date.now() + 60_000,
  };
  const intent = randomUUID();
  await desktopOpening(process.env).arm(intent);
  const send = (fields: Record<string, unknown>) =>
    fetch(new URL(BUYER_API.CHANNEL_CHAT_PATH, host.url), {
      method: 'POST',
      headers: { ...headers, 'if-match': '"' + policyId + '"' },
      body: JSON.stringify({
        ...fields,
        model: policy.model,
        messages: [{ role: 'user', content: 'test' }],
      }),
    });
  const manual = { [BUYER_API.SELLER_CHOICE_FIELD]: seller };
  const auto = { [BUYER_API.AUTO_FIELD]: true };
  for (const mode of [manual, auto]) {
    assert.equal(
      (
        await send({
          ...mode,
          [BUYER_API.OPENING_INTENT_FIELD]: intent,
          [BUYER_API.REPLACEMENT_CONFIRMED_FIELD]: true,
        })
      ).status,
      200,
    );
    assert.equal(routes.at(-1)?.replacementConfirmed, true);
    assert.equal(
      (await send({ ...mode, [BUYER_API.OPENING_INTENT_FIELD]: intent }))
        .status,
      200,
    );
    assert.equal(routes.at(-1)?.replacementConfirmed, undefined);
    for (const refused of [
      { [BUYER_API.REPLACEMENT_CONFIRMED_FIELD]: true },
      {
        [BUYER_API.OPENING_INTENT_FIELD]: intent,
        [BUYER_API.REPLACEMENT_CONFIRMED_FIELD]: false,
      },
      {
        [BUYER_API.OPENING_INTENT_FIELD]: intent,
        [BUYER_API.REPLACEMENT_CONFIRMED_FIELD]: 'yes',
      },
    ]) {
      const response = await send({ ...mode, ...refused });
      assert.equal(response.status, 400);
      assert.equal(
        (await response.json()).error[BUYER_API.NEVER_SENT_FIELD],
        true,
      );
    }
  }
  assert.equal(routes.length, 4);
});

void test('a confirmation counts only for the seller holding the channel, an armed intent and the Desktop itself', async (t) => {
  await temporaryHome(t);
  const intent = randomUUID();
  const seller = 'a'.repeat(64);
  const stored = async () => seller;
  const armed = async (id: string) => id === intent;
  assert.equal(
    await replacementConfirmedFor(true, false, intent, seller, stored, armed),
    true,
  );
  assert.equal(
    await replacementConfirmedFor(false, false, intent, seller, stored, armed),
    false,
  );
  assert.equal(
    await replacementConfirmedFor(true, true, intent, seller, stored, armed),
    false,
  );
  assert.equal(
    await replacementConfirmedFor(
      true,
      false,
      undefined,
      seller,
      stored,
      armed,
    ),
    false,
  );
  assert.equal(
    await replacementConfirmedFor(
      true,
      false,
      randomUUID(),
      seller,
      stored,
      armed,
    ),
    false,
  );
  assert.equal(
    await replacementConfirmedFor(
      true,
      false,
      intent,
      'b'.repeat(64),
      stored,
      armed,
    ),
    false,
  );
  assert.equal(
    await replacementConfirmedFor(
      true,
      false,
      intent,
      seller,
      async () => undefined,
      armed,
    ),
    false,
  );
});

void test('the Desktop replacement hook allows one confirmed request while its intent is armed', async (t) => {
  await temporaryHome(t);
  const intent = randomUUID();
  const opening = desktopOpening(process.env);
  await opening.arm(intent);
  const openingIntent = new AsyncLocalStorage<string | undefined>();
  const confirmed = '00'.repeat(16);
  const plain = '11'.repeat(16);
  const selections = new Map([
    [confirmed, { replacementConfirmed: true }],
    [plain, {}],
  ]);
  const permissions = desktopPermissions(
    {
      selections: selections as Parameters<
        typeof desktopPermissions
      >[0]['selections'],
      sending: new Map(),
      openingIntent,
    },
    false,
  );
  const allowed = (requestId: string, id: string | undefined) =>
    openingIntent.run(id, () => permissions.replacementAllowed(requestId));
  assert.equal(await allowed(confirmed, intent), true);
  assert.equal(await allowed(plain, intent), false);
  assert.equal(await allowed(confirmed, undefined), false);
  assert.equal(await allowed('22'.repeat(16), intent), false);
  await opening.consume(intent);
  assert.equal(await allowed(confirmed, intent), false);
});
