import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  executeApiKeySession,
  reserveApiKey,
} from '@gyblos/buyer/api-key-execution';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { MAINNET, MAINNET_USDC } from '@gyblos/config/network';
import { managedBuyer } from '@gyblos/gateway/host';
import { channelCost, grossPrices } from '@gyblos/gateway/managed-pricing';
import {
  createBuyerApiKeys,
  type BuyerApiKeyOperation,
} from '@gyblos/node/buyer-api-keys';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { blockProduct } from './support/batch-block-product';
import { OPERATOR_TOKEN } from './support/buyer-http-auth';
import { asMap } from './support/gateway';
import {
  managedGateway,
  merchantModel,
  paidInput,
} from './support/gateway-managed';
import { options } from './support/gateway-managed-buyer';
import { connect } from './support/gateway-recheck';

for (const proofCase of ['matching', 'wrong digest', 'wrong expiry'])
  void test(
    `managed engine timeout recovers zero only with the exact confirmed release (${proofCase})`,
    { timeout: 15000 },
    async (t) => {
      const valid = proofCase === 'matching';
      let current: BuyerApiKeyOperation | undefined;
      const channel = await blockProduct({
        maxInFlight: 2,
        managed: {
          network: MAINNET,
          mint: MAINNET_USDC,
          credentialId: () => current?.keyId,
          unsentRelease: () => current?.releaseUnsent,
          beforeInference: async (id, _ref, digest) => {
            assert.ok(current);
            await current.bindExecution(id, digest);
          },
        },
      });
      t.after(channel.close);
      const { f, offers, buyer } = channel;
      offers.generate(async () => {
        throw new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT);
      });
      if (proofCase === 'wrong digest')
        f.seller().absentRequest = () => ({ releasedDigest: 'e'.repeat(64) });
      if (proofCase === 'wrong expiry') {
        const remote = f.seller();
        const { absentRequest } = remote;
        assert.ok(absentRequest);
        const snapshot = remote.snapshot.bind(remote);
        let answering = false;
        remote.absentRequest = (id) => {
          answering = true;
          return absentRequest(id);
        };
        remote.snapshot = () => {
          const state = snapshot();
          if (!answering) return state;
          answering = false;
          return { ...state, expiresAt: state.expiresAt + 1 };
        };
      }
      const quote = await offers.quote(1);
      const { nodeId: seller, selection } = quote.offer;
      const model = selection.modelId;
      const price = {
        ...merchantModel,
        model,
        inputAtomicPerMtok: '7692307',
        outputAtomicPerMtok: '7692307',
      };
      assert.deepEqual(grossPrices(price), quote.offer.prices);
      const scope = {
        network: MAINNET,
        mint: MAINNET_USDC,
        payer: f.terms.buyer,
      };
      let saved: string | undefined;
      const open = async () => {
        const keys = await createBuyerApiKeys({
          scope,
          files: {
            read: async () => saved,
            write: async (value) => {
              saved = value;
            },
          },
        });
        t.after(() => keys.close());
        return keys;
      };
      const keys = await open();
      const key = await keys.create('synthetic', '1000');
      let failure: unknown;
      const host = async (apiKeys: typeof keys) => {
        const server = await startFreeBuyerHttp(
          async (_input, signal, _emit, _route, permission) => {
            assert.ok(permission);
            current = permission;
            await reserveApiKey(permission, quote, signal);
            try {
              await executeApiKeySession(permission, seller, () =>
                buyer.execute(quote, offers.input, signal),
              );
              assert.fail('the engine timed out');
            } catch (error) {
              assert.equal(signal.aborted, false);
              failure = error;
              throw error;
            }
          },
          {
            selection,
            maxTokens: 128,
            paidAnswers: true,
            pinnedNodeId: seller,
          },
          {
            port: 0,
            token: OPERATOR_TOKEN,
            apiKeys,
            classify: classifyPaidError,
            desktopPolicy: {
              ...scope,
              maxAtomic: '1000',
              depositAtomic: '1000',
              lifetimeMs: 600000,
            },
          },
        );
        t.after(() => server.close());
        const connector = managedBuyer({
          ...options(),
          GATEWAY_ACCOUNT: 'managed-' + seller,
          GATEWAY_MANAGED_MODELS: JSON.stringify([model]),
          GATEWAY_MANAGED_BUYER_PORT: new URL(server.url).port,
          GATEWAY_MANAGED_BUYER_KEY: key.secret,
        });
        return { server, connector };
      };
      const first = await host(keys);
      const gateway = await managedGateway(
        t,
        async (_account, cmd, data, signal) =>
          first.connector.run(cmd, data, signal),
      );
      gateway.configure([{ ...gateway.seller, seller, models: [price] }]);
      await gateway.fund();
      const secret = await gateway.spend();
      const headers = { 'idempotency-key': 'engine-timeout' };
      const response = await gateway.post(secret, paidInput, headers);
      const requestId = response.headers.get('x-request-id');
      assert.ok(requestId);
      assert.ok(failure instanceof BatchChannelError);
      assert.equal(failure.code, PAID_EXECUTION_CODES.TIMEOUT);
      assert.equal(response.status, 502);
      const held = (await gateway.balance()).heldMicros;
      assert.ok(typeof held === 'number' && held > 0);
      assert.equal(
        f.buyer.snapshot().reservedAtomic,
        valid ? '0' : quote.offer.maxAtomic,
      );
      assert.equal(f.seller().snapshot().reservedAtomic, '0');
      await first.server.close();
      await keys.close();
      const restored = await open();
      const summary = (await restored.snapshot()).keys[0]!;
      assert.equal(summary.reservedAtomic, valid ? '0' : quote.offer.maxAtomic);
      assert.equal(summary.spentAtomic, '0');
      assert.equal(restored.managedReceipt(key.id, requestId), undefined);
      const { connector } = await host(restored);
      const maxAtomic = String(
        channelCost(price, {
          input: price.maxInputTokens,
          output: paidInput.max_tokens,
        }),
      );
      const lookup = {
        requestId,
        seller,
        model,
        prices: grossPrices(price),
        maxAtomic,
      };
      const proof = await connector.run('receipt', lookup, t.signal);
      assert.equal(proof.status, valid ? 422 : 503);
      const data = await asMap(proof);
      const sweep = connect(gateway, () => ({ status: proof.status, data }));
      gateway.db.raw
        .prepare('UPDATE managed_calls SET review=0 WHERE id=?')
        .run(requestId);
      await Promise.all([sweep.run(), sweep.run()]);
      await sweep.run();
      assert.deepEqual(
        sweep.calls.map((item) => item.body),
        [lookup],
      );
      assert.equal((await gateway.balance()).heldMicros, valid ? 0 : held);
      assert.deepEqual(
        (await gateway.entries()).map((row) => row.kind),
        valid ? ['release', 'hold', 'topup'] : ['hold', 'topup'],
      );
      assert.equal(
        (await gateway.post(secret, paidInput, headers)).status,
        409,
      );
      assert.equal(offers.generations(), 1);
      assert.deepEqual(f.calls, ['deposit']);
    },
  );
