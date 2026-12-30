import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const LOST = 'a deposit of this buyer that never landed';
for (const [name, lostAgoMs, waitable, unreached = false] of [
  [`busy just after ${LOST} is not waited for`, 0, false],
  [`out of reach just after ${LOST} can be waited for`, 0, true, true],
  [
    `busy long after ${LOST} can be waited for`,
    BATCH_SESSION_DEFAULTS.openingHeldMs,
    true,
  ],
  ['busy before any deposit of this buyer can be waited for', undefined, true],
] as const)
  void test(`a seller ${name}`, async (t) => {
    const fixture = await multisellerLoopback();
    const { pool: open, now } = fixture.options;
    let lost = false;
    const buyer = createBuyerSessionPool({
      ...fixture.options,
      openingSupportsBlocks: false,
      endpoint: {
        ...fixture.options.endpoint,
        connect: async (...args) => {
          if (lost && unreached) throw new Error('synthetic refused');
          return fixture.options.endpoint.connect(...args);
        },
      },
      pool: async () => {
        const pool = await open();
        return {
          ...pool,
          list: async () =>
            (await pool.list()).map((entry) =>
              lost && entry.stored && lostAgoMs !== undefined
                ? {
                    ...entry,
                    stored: {
                      ...entry.stored,
                      notCreated: true as const,
                      lastActivity: now() - lostAgoMs,
                    },
                  }
                : entry,
            ),
        };
      },
    });
    t.after(async () => {
      await buyer.close();
      await fixture.close();
    });
    const [offer] = fixture.offers;
    assert.ok(offer);
    const ask = async (id: number) =>
      buyer.execute(
        await offer.quote(id),
        offer.input,
        AbortSignal.timeout(3000),
      );
    if (lostAgoMs !== undefined) await ask(1);
    lost = true;
    Object.defineProperty(offer, 'live', {
      get: () => {
        throw new BatchChannelError(SESSION_CODES.BUSY);
      },
    });
    const refused = {
      name: 'UnsentSellerBusyError',
      code: unreached ? PAID_EXECUTION_CODES.PEER : BUYER_ROUTING_CODES.BUSY,
      waitable,
    };
    await assert.rejects(ask(2), refused);
    await assert.rejects(
      buyer.prepare(await offer.quote(3), t.signal),
      refused,
    );
  });
