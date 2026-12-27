import assert from 'node:assert/strict';

import { chatAnswerCount, chatQuestions } from './cli-e2e-chat';
import type { CliE2eFirstDay } from './cli-e2e-first-day';
import { cliE2eUntil } from './cli-e2e-wait';

const ENTER = '';
const ACCEPTED_DEFAULTS = 6;

export async function firstDayListed(seller: CliE2eFirstDay) {
  await cliE2eUntil(
    async () =>
      (await seller.run(['seller', 'status', '--online'])).stdout.includes(
        'listed in the index',
      ) || undefined,
    () => undefined,
    'listed in the index',
  );
}

export async function firstDayBuyer(seller: CliE2eFirstDay, model: string) {
  return seller.host.buyer(
    [{ role: await seller.role(), directAddresses: [] }],
    (config) => {
      config.sellers = [];
    },
    {
      answers: [
        ENTER,
        model,
        ...Array.from({ length: ACCEPTED_DEFAULTS }, () => ENTER),
        seller.host.index.baseUrl,
        ENTER,
        seller.registration.indexUrl,
        'y',
      ],
    },
  );
}

export async function firstDayFreeAnswer(
  buyer: Awaited<ReturnType<typeof firstDayBuyer>>,
  chat: readonly string[],
) {
  const before = await buyer.balance();
  const free = await buyer.run(chat, chatQuestions('first free question'));
  assert.equal(free.code, 0, free.stderr);
  assert.equal(chatAnswerCount(free.stdout), 1, free.stdout + free.stderr);
  assert.equal(await buyer.balance(), before);
  return before;
}
