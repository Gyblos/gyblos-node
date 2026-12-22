import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import { RECEIPT_WORK } from '@gyblos/node/constants';
import { RECEIPT_CHANNEL_METHODS } from '@gyblos/protocol/constants';
import { parseReceiptChannelRequest } from '@gyblos/protocol/receipt-channel';

import { nativeFreeReceiptFixture } from './support/free-receipts';
import { within } from './support/native-fixture';
import { NATIVE_CAPABILITY } from './support/native-runtime';

type Fixture = Awaited<ReturnType<typeof nativeFreeReceiptFixture>>;

function storeOnLookup(f: Fixture, onLookup: () => void = () => {}) {
  const publish = f.sellerReceipts.publisher.publish.bind(
    f.sellerReceipts.publisher,
  );
  let pending: Parameters<typeof publish>[0] | undefined;
  f.sellerReceipts.publisher.publish = (record) => {
    pending = record;
  };
  const respond = f.sellerReceipts.service.respond.bind(
    f.sellerReceipts.service,
  );
  f.sellerReceipts.service.respond = async (value, ...args) => {
    if (
      parseReceiptChannelRequest(value).method === RECEIPT_CHANNEL_METHODS.GET
    ) {
      onLookup();
      if (pending) publish(pending);
      pending = undefined;
    }
    return respond(value, ...args);
  };
}

async function lookupDuringStore(holdMs: number) {
  const f = await nativeFreeReceiptFixture(true, {
    awaitPublication: false,
    holdBudgets: true,
    queryMs: CONTROL_CAPACITY.queryMs,
  });
  let arrived = () => {};
  const lookup = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  let gets = 0;
  const put = f.sellerStore.put.bind(f.sellerStore);
  f.sellerStore.put = async (...args) => {
    await lookup;
    await delay(holdMs);
    await put(...args);
  };
  storeOnLookup(f, () => {
    gets++;
    arrived();
  });
  try {
    assert.equal((await within(f.execute(true))).text, 'é😀');
    await within(f.buyerReceipts.settled());
    await within(f.sellerReceipts.settled());
    assert.equal(f.sellerReceipts.health().saved, 1);
    assert.equal(f.buyerReceipts.health().saved, 1);
    assert.equal(f.buyerReceipts.health().failed, 0);
    assert.equal(gets, 1);
    assert.equal(f.calls(), 1);
  } finally {
    arrived();
    await f.close();
  }
}

void test(
  'native seller answers a receipt lookup that arrives while it is still storing that receipt',
  { skip: NATIVE_CAPABILITY.transportSkip },
  () => lookupDuringStore(RECEIPT_WORK.retryMs),
);

void test(
  "native seller answers a lookup for a receipt still storing for the length of the buyer's retry delays",
  { skip: NATIVE_CAPABILITY.transportSkip },
  () => lookupDuringStore(RECEIPT_WORK.retryMs * RECEIPT_WORK.attempts),
);

void test(
  'native seller lookup waiting for a store does not read the store after the seller receipt runtime closes',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async () => {
    const f = await nativeFreeReceiptFixture(true, {
      awaitPublication: false,
      queryMs: CONTROL_CAPACITY.queryMs,
    });
    storeOnLookup(f);
    let missed = () => {};
    const waiting = new Promise<void>((resolve) => {
      missed = resolve;
    });
    let release = () => {};
    const storing = new Promise<void>((resolve) => {
      release = resolve;
    });
    let budget: AbortSignal | undefined;
    const put = f.sellerStore.put.bind(f.sellerStore);
    f.sellerStore.put = async (...args) => {
      budget = args[1];
      await storing;
      await put(...args);
    };
    let closed = false;
    let loadsAfterClose = 0;
    const load = f.sellerStore.load.bind(f.sellerStore);
    f.sellerStore.load = async (...args) => {
      if (closed) loadsAfterClose++;
      const found = await load(...args);
      if (!found) missed();
      return found;
    };
    try {
      assert.equal((await within(f.execute(true))).text, 'é😀');
      await within(waiting);
      await delay(RECEIPT_WORK.retryMs);
      assert.equal(budget?.aborted, false);
      closed = true;
      await f.sellerReceipts.close();
      await delay(RECEIPT_WORK.retryMs);
      assert.equal(loadsAfterClose, 0);
    } finally {
      release();
      await f.close();
    }
  },
);

void test(
  'native seller receipt runtime settles only after a lookup that waited for a store has read it',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async () => {
    const f = await nativeFreeReceiptFixture(true, {
      awaitPublication: false,
      queryMs: CONTROL_CAPACITY.queryMs,
    });
    storeOnLookup(f);
    let missed = () => {};
    const waiting = new Promise<void>((resolve) => {
      missed = resolve;
    });
    let release = () => {};
    const storing = new Promise<void>((resolve) => {
      release = resolve;
    });
    let stored = false;
    const put = f.sellerStore.put.bind(f.sellerStore);
    f.sellerStore.put = async (...args) => {
      await storing;
      await put(...args);
      stored = true;
    };
    let reloading = () => {};
    const reloadStarted = new Promise<void>((resolve) => {
      reloading = resolve;
    });
    let finishReload = () => {};
    const reloadHeld = new Promise<void>((resolve) => {
      finishReload = resolve;
    });
    const load = f.sellerStore.load.bind(f.sellerStore);
    f.sellerStore.load = async (...args) => {
      if (stored) {
        reloading();
        await reloadHeld;
        return load(...args);
      }
      const found = await load(...args);
      if (!found) missed();
      return found;
    };
    try {
      assert.equal((await within(f.execute(true))).text, 'é😀');
      await within(waiting);
      release();
      await within(reloadStarted);
      const settled = f.sellerReceipts.settled().then(() => 'settled');
      assert.equal(
        await Promise.race([
          settled,
          delay(RECEIPT_WORK.retryMs).then(() => 'reading'),
        ]),
        'reading',
      );
      finishReload();
      assert.equal(await within(settled), 'settled');
    } finally {
      release();
      finishReload();
      await f.close();
    }
  },
);
