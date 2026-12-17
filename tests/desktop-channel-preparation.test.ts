import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { channelPreparationTrigger } from '@gyblos/desktop/channel-preparation';

const DELAY_MS = 40;

void test('a paid selection prepares one channel, and only the last one, once the selection settles', async () => {
  const prepared: string[] = [];
  const trigger = channelPreparationTrigger({
    delayMs: DELAY_MS,
    prepare: (offerId) => {
      prepared.push(offerId);
    },
  });
  trigger.select('offer-a');
  trigger.select('offer-b');
  trigger.select('offer-c');
  assert.deepEqual(prepared, []);
  await delay(DELAY_MS * 3);
  assert.deepEqual(prepared, ['offer-c']);
  trigger.dispose();
});

void test('a free model cancels a pending paid selection and prepares nothing', async () => {
  const prepared: string[] = [];
  const trigger = channelPreparationTrigger({
    delayMs: DELAY_MS,
    prepare: (offerId) => {
      prepared.push(offerId);
    },
  });
  trigger.select('offer-a');
  trigger.select(undefined);
  await delay(DELAY_MS * 3);
  assert.deepEqual(prepared, []);
  trigger.dispose();
});

void test('a free model on its own prepares nothing', async () => {
  const prepared: string[] = [];
  const trigger = channelPreparationTrigger({
    delayMs: DELAY_MS,
    prepare: (offerId) => {
      prepared.push(offerId);
    },
  });
  trigger.select(undefined);
  await delay(DELAY_MS * 3);
  assert.deepEqual(prepared, []);
  trigger.dispose();
});
