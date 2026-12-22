import assert from 'node:assert/strict';
import test from 'node:test';

import { chatTurn, type ChatTurnOptions } from '@gyblos/buyer/chat-cli-turn';
import { SOLANA_NETWORK_CAIP2, SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import { chatSession } from '@gyblos/node-app/buyer-chat-cli';

const noRequest: typeof fetch = async () => assert.fail('no request expected');

void test('a 402 INSUFFICIENT_WALLET_BALANCE body parses the structured shortfall and neverSent', async () => {
  const options: ChatTurnOptions = {
    model: 'synthetic',
    maxTokens: 8,
    prompt: 'example',
    paid: true,
    write: () => {},
  };
  const request: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        error: {
          code: 'INSUFFICIENT_WALLET_BALANCE',
          message: 'human reason',
          gyblos_never_sent: true,
          required_atomic: '1000000',
          balance_atomic: '200000',
          network: SOLANA_NETWORK_CAIP2[SOLANA_NETWORKS.DEVNET],
          mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
          deposit_address: 'BuyerAddress111111111111111111111111111',
        },
      }),
      { status: 402 },
    );
  const result = await chatTurn(options, request);
  assert.equal(result.status, 'uncertain');
  assert.equal(result.code, 'INSUFFICIENT_WALLET_BALANCE');
  assert.equal(result.neverSent, true);
  assert.deepEqual(result.wallet, {
    required_atomic: '1000000',
    balance_atomic: '200000',
    network: SOLANA_NETWORK_CAIP2[SOLANA_NETWORKS.DEVNET],
    mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    deposit_address: 'BuyerAddress111111111111111111111111111',
  });
});

void test('the chat prints the shortfall with the deposit address and never says a never-sent request may have been sent', async () => {
  const output: string[] = [];
  const wallet = {
    required_atomic: '1000000',
    balance_atomic: '200000',
    network: SOLANA_NETWORK_CAIP2[SOLANA_NETWORKS.DEVNET],
    mint: 'mint',
    deposit_address: 'BuyerAddress111111111111111111111111111',
  };
  const exit = await chatSession({
    model: 'synthetic',
    maxTokens: 8,
    maxAtomic: '1000000',
    network: SOLANA_NETWORKS.DEVNET,
    request: noRequest,
    read: async () => 'hello',
    write: (text) => output.push(text),
    turn: async () => ({
      status: 'uncertain' as const,
      code: 'INSUFFICIENT_WALLET_BALANCE',
      neverSent: true,
      wallet,
    }),
  });
  const text = output.join('');
  assert.match(text, /INSUFFICIENT_WALLET_BALANCE/);
  assert.match(text, /need 1\.00 USDC, you have 0\.20 USDC \(devnet\)/);
  assert.match(
    text,
    /Deposit USDC to: BuyerAddress111111111111111111111111111/,
  );
  assert.ok(!text.includes('may have been sent'));
  assert.equal(exit?.exitCode, 3);
});

void test('the chat prints the reason the buyer gives beside the code, and never control characters', async () => {
  const code = SELLER_SELECTION_CODES.NO_CANDIDATES;
  const failure = async (message: string, given: string = code) => {
    const output: string[] = [];
    await chatSession({
      model: 'synthetic',
      maxTokens: 8,
      maxAtomic: '1000000',
      network: SOLANA_NETWORKS.DEVNET,
      request: async () =>
        new Response(
          JSON.stringify({
            error: {
              code: given,
              message,
              gyblos_never_sent: true,
            },
          }),
          { status: 503 },
        ),
      read: async () => {
        output.length = 0;
        return 'hello';
      },
      write: (text) => output.push(text),
    });
    return output.join('');
  };
  const unsent =
    'The request was never sent; nothing was charged. No retry was made.\n';
  assert.equal(
    await failure('Retry in 30 s.'),
    `\nError: ${code}\nRetry in 30 s.\n${unsent}`,
  );
  assert.equal(
    await failure('The selected seller is busy.', BUYER_ROUTING_CODES.BUSY),
    `\nThe selected seller is busy.\n${unsent}`,
  );
  for (const refused of [
    code,
    'clear \u001b[2J the screen',
    'reversed \u202e text',
    'x'.repeat(601),
    '',
  ])
    assert.equal(await failure(refused), `\nError: ${code}\n${unsent}`);
});
