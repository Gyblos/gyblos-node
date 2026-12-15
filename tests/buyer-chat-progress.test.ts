import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

import { main as chatMain } from '@gyblos/node-app/buyer-chat-cli';
import type { OpeningProgress } from '@gyblos/node/batch-buyer';
import { OPENING_PROGRESS_PHASES } from '@gyblos/node/constants';

void test('buyer chat passes its opening progress to the buyer and prints it on the progress stream', async () => {
  const progress: string[] = [];
  const exitCode = process.exitCode;
  let received: ((event: OpeningProgress) => void) | undefined;
  try {
    await chatMain(
      {
        input: Readable.from([]),
        output: new Writable({
          write(_chunk, _encoding, done) {
            done();
          },
        }),
        progress: (text) => progress.push(text),
        start: async (options: {
          port: number;
          onOpeningProgress?: (event: OpeningProgress) => void;
        }) => {
          received = options.onOpeningProgress;
          throw new Error('stop after capture');
        },
      },
      [],
    );
  } finally {
    process.exitCode = exitCode;
  }
  received?.({
    requestId: 'req-1',
    phase: OPENING_PROGRESS_PHASES.OPENING,
    elapsedMs: 5200,
  });
  assert.equal(
    progress.join(''),
    'Preparing payment, phase opening, 5 s elapsed. Your question is sent when the channel is ready, while the price quote is still valid. If the price quote expires after the deposit, the same seller is asked for a new one; the question is not sent if its price rose.\n',
  );
});
