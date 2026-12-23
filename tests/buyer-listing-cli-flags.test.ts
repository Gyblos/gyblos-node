import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import test, { type TestContext } from 'node:test';

import { main } from '@gyblos/node-app/buyer-chat-cli';

const NODE = 'node-a';

async function startOptions(context: TestContext, argv: string[]) {
  const previous = process.exitCode;
  let received: Record<string, unknown> | undefined;
  context.mock.method(console, 'error', () => undefined);
  try {
    await main(
      {
        start: async (options) => {
          received = options;
          throw new Error('stop before a buyer starts');
        },
        input: Readable.from([]),
        output: new Writable({
          write(_chunk, _encoding, done) {
            done();
          },
        }),
      },
      argv,
    );
  } finally {
    process.exitCode = previous;
  }
  assert.ok(received, 'the chat handed its options to the starter');
  return received;
}

void test('chat with --seller guards paid prices against the confirmed listing', async (context) => {
  const options = await startOptions(context, ['--seller', NODE]);
  assert.equal(options.pinnedNodeId, NODE);
  assert.equal(typeof options.readListings, 'function');
  assert.equal(typeof options.recordListing, 'function');
  assert.equal(options.acceptPriceChange, undefined);
});

void test('chat --accept-price-change with --seller accepts the seller price rise explicitly', async (context) => {
  const options = await startOptions(context, [
    '--seller',
    NODE,
    '--accept-price-change',
  ]);
  assert.equal(options.pinnedNodeId, NODE);
  assert.equal(options.acceptPriceChange, true);
});

void test('chat reports a seller price drop on its progress output and does not refuse the question', async (context) => {
  const previous = process.exitCode;
  const lines: string[] = [];
  context.mock.method(console, 'error', () => undefined);
  try {
    await main(
      {
        start: async (options) => {
          const notify: unknown =
            'onPriceDrop' in options ? options.onPriceDrop : undefined;
          assert.equal(typeof notify, 'function');
          if (typeof notify === 'function')
            notify({
              nodeId: NODE,
              modelId: 'model-a',
              listed: {
                inputAtomicPerMtok: '100000',
                outputAtomicPerMtok: '400000',
              },
              live: {
                inputAtomicPerMtok: '80000',
                outputAtomicPerMtok: '300000',
              },
            });
          throw new Error('stop before a buyer starts');
        },
        progress: (text) => {
          lines.push(text);
        },
        input: Readable.from([]),
        output: new Writable({
          write(_chunk, _encoding, done) {
            done();
          },
        }),
      },
      ['--seller', NODE],
    );
  } finally {
    process.exitCode = previous;
  }
  assert.deepEqual(lines, [
    `Seller ${NODE} lowered its price for model-a: from 0.10 to 0.08 USDC input and from 0.40 to 0.30 USDC output per million tokens. This question is paid at the lower price.\n`,
  ]);
});

void test('chat requests Auto ceilings only after explicit consent', async (t) => {
  const options = await startOptions(t, ['--auto-price-ceilings']);
  assert.equal(options.autoPriceCeilings, true);
});

void test('chat accepts the five percent flag for a pinned seller', async (t) => {
  const options = await startOptions(t, [
    '--seller',
    NODE,
    '--price-tolerance',
    '5',
  ]);
  assert.equal(options.allowPinnedMargin, true);
  assert.equal(options.acceptPriceChange, undefined);
});

void test('chat rejects mixed or invalid price consent before starting a buyer', async (t) => {
  const previous = process.exitCode;
  t.mock.method(console, 'error', () => undefined);
  let starts = 0;
  try {
    for (const args of [
      ['--price-tolerance', '5'],
      ['--seller', NODE, '--price-tolerance', '10'],
      ['--seller', NODE, '--price-tolerance', '5', '--accept-price-change'],
      ['--seller', NODE, '--auto-price-ceilings'],
      ['--auto-price-ceilings', '--accept-price-change'],
    ]) {
      process.exitCode = 0;
      await main(
        {
          start: async () => {
            starts++;
            throw new Error('invalid consent');
          },
        },
        args,
      );
      assert.equal(process.exitCode, 1);
    }
  } finally {
    process.exitCode = previous;
  }
  assert.equal(starts, 0);
});
