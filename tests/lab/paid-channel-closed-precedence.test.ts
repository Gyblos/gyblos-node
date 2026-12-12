import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { ENGINE_DONE_REASONS, MODEL_IDS } from '@gyblos/protocol/constants';
import type { EngineInput, EngineResult } from '@gyblos/protocol/engine';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { buyerChannel } from '../support/buyer-channel';
import { HTTP_MULTI } from '../support/http-multiseller-constants';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { PAID_ACCEPTANCE } from '../support/paid-acceptance-constants';
import { paidAcceptanceMeter } from '../support/paid-acceptance-engine';
import { retireChannelAsAdvanced } from '../support/retire-channel-advanced';
import { buyerClient } from '../support/session-product-client';
import { sessionProductHost } from '../support/session-product-host';

const deadline = () => AbortSignal.timeout(30000);

void test(
  'a request that loses selection while the replacement inference runs is refused closed and never sent',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
  async (t) => {
    const request = globalThis.fetch;
    let served = 0;
    let openStarted = () => {};
    const inferenceStarted = new Promise<void>((resolve) => {
      openStarted = resolve;
    });
    const host = await sessionProductHost(undefined, undefined, {
      meter: paidAcceptanceMeter,
      observe: () => {},
      generate: async (input: EngineInput): Promise<EngineResult> => {
        served++;
        const text = served === 1 ? PAID_ACCEPTANCE.text : 'brief';
        await input.onText?.(text);
        if (served > 1) {
          openStarted();
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        return {
          text,
          finishReason: ENGINE_DONE_REASONS.STOP,
          usage: {
            inputTokens: 2,
            outputTokens: [...text].length,
            inputDurationNs: 0,
            outputDurationNs: 0,
            totalDurationNs: 0,
            loadDurationNs: 0,
          },
        };
      },
    });
    t.after(host.close);
    const first = await buyerClient(host, request, '50000');
    const second = await buyerClient(host, request, '50000');
    const opened = await first.ask(64, deadline());
    assert.equal(opened.status, 200, await opened.clone().text());
    const stored = await buyerChannel();
    assert.ok(stored?.snapshot.channelId);
    const retired = stored.snapshot.channelId;
    retireChannelAsAdvanced(host)(stored);
    await host.restartBuyer();
    const askMarked = (secret: string, marker: string) =>
      request(host.buyer().url, {
        signal: deadline(),
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + secret,
          'content-type': 'application/json',
          [HTTP_MULTI.traceHeader]: marker,
        },
        body: JSON.stringify({
          model: MODEL_IDS.QWEN3_0_6B,
          messages: [{ role: 'user', content: marker }],
          max_completion_tokens: 64,
        }),
      });
    const winner = askMarked(first.delegated, 'client-a');
    await inferenceStarted;
    const loser = await askMarked(second.delegated, 'client-b');
    const loserText = await loser.text();
    const loserBody: unknown = JSON.parse(loserText);
    const winnerResponse = await winner;
    const code =
      (loserBody as { error?: { code?: string } })?.error?.code ?? 'none';
    const neverSent = (loserBody as { error?: Record<string, unknown> })
      ?.error?.[BUYER_API.NEVER_SENT_FIELD];
    assert.equal(loser.status, 400, loserText);
    assert.equal(code, SESSION_CODES.CLOSED);
    assert.equal(neverSent, true);
    assert.equal(
      winnerResponse.status,
      200,
      await winnerResponse.clone().text(),
    );
    assert.notEqual((await buyerChannel())?.snapshot.channelId, retired);
  },
);
