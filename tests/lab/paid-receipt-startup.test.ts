// The ordinary buyer must preserve the loaded tokenizer's block capability; homes and finance are synthetic.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { chatSession } from '@gyblos/node-app/buyer-chat-cli';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';

import { blockTestMeter } from '../support/batch-block-product';
import { buyerChannel, buyerChannelPaths } from '../support/buyer-channel';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { sessionProductHost } from '../support/session-product-host';

void test(
  'ordinary buyer startup retains block verification supplied by its tokenizer',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const host = await sessionProductHost(OFFER_PRICING_KINDS.PAID, undefined, {
      meter: blockTestMeter,
      observe() {},
    });
    t.after(host.close);
    let questions = 0;
    let output = '';
    await chatSession({
      ...host.buyer().chat,
      read: async () => (++questions === 1 ? 'synthetic' : '/exit'),
      write: (text) => {
        output += text;
      },
    });
    assert.match(output, /Approved this question/);
    assert.deepEqual(host.finance.calls, ['deposit']);
    assert.equal(host.engine.attempts(), 1);
    const record: unknown = JSON.parse(
      await readFile((await buyerChannelPaths()).state, 'utf8'),
    );
    assert.ok(
      record && typeof record === 'object' && 'blocks' in record,
      'the real startup must select the block channel when its loaded meter supports it',
    );
  },
);

void test(
  'ordinary buyer restores an unacknowledged block before loading the tokenizer or accepting another prompt',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    let loads = 0;
    const host = await sessionProductHost(OFFER_PRICING_KINDS.PAID, undefined, {
      meter: blockTestMeter,
      loadMeter: async () => {
        loads++;
        return blockTestMeter;
      },
      observe() {},
    });
    t.after(host.close);
    host.finance.loseAcknowledgment(1);
    let questions = 0;
    let output = '';
    await chatSession({
      ...host.buyer().chat,
      read: async () => (++questions === 1 ? 'synthetic' : '/exit'),
      write: (text) => {
        output += text;
      },
    });
    assert.match(output, /No retry was made/);
    assert.equal(host.engine.attempts(), 1);
    assert.equal(host.finance.approvals(), 2);
    assert.equal(loads, 1);
    const ask = async (prompt: string) => {
      let asked = 0;
      let answer = '';
      await chatSession({
        ...host.buyer().chat,
        read: async () => (++asked === 1 ? prompt : '/exit'),
        write: (text) => {
          answer += text;
        },
      });
      return answer;
    };
    assert.match(await ask('same runtime'), /NO_SELLER_CANDIDATES/);
    assert.equal(
      host.engine.attempts(),
      1,
      'the original prompt is never repeated and the retired seller is not used for the rest of the runtime',
    );
    assert.equal(
      host.finance.approvals(),
      2,
      'the retired seller gets no new approval in the runtime that restored the block',
    );
    assert.equal(
      loads,
      1,
      'with no seller candidate the next prompt is refused before the tokenizer loads again',
    );
    await host.restartBoth();
    assert.match(
      await ask('new synthetic'),
      /cumulative: 0\.000092 of/,
      'the restored block is not approved again: the next answer continues from its cumulative amount',
    );
    assert.equal(host.engine.attempts(), 2);
    assert.equal(host.finance.approvals(), 4);
    assert.deepEqual(host.finance.calls, ['deposit']);
  },
);
