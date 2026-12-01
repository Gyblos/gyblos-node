import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { RECEIPT_WORK } from '@gyblos/node/constants';
import { RECEIPT_CHANNEL_METHODS } from '@gyblos/protocol/constants';
import { parseReceiptChannelRequest } from '@gyblos/protocol/receipt-channel';

import { nativeFreeReceiptFixture } from './support/free-receipts';
import { within } from './support/native-fixture';
import { NATIVE_CAPABILITY } from './support/native-runtime';

async function lookupDuringStore(holdMs: number) {
  const f = await nativeFreeReceiptFixture(true, { awaitPublication: false });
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
  const respond = f.sellerReceipts.service.respond.bind(
    f.sellerReceipts.service,
  );
  f.sellerReceipts.service.respond = async (value, ...args) => {
    if (
      parseReceiptChannelRequest(value).method === RECEIPT_CHANNEL_METHODS.GET
    ) {
      gets++;
      arrived();
    }
    return respond(value, ...args);
  };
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
    const f = await nativeFreeReceiptFixture(true, { awaitPublication: false });
    let arrived = () => {};
    const lookup = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    let release = () => {};
    const storing = new Promise<void>((resolve) => {
      release = resolve;
    });
    const put = f.sellerStore.put.bind(f.sellerStore);
    f.sellerStore.put = async (...args) => {
      await storing;
      await put(...args);
    };
    let closed = false;
    let loadsAfterClose = 0;
    const load = f.sellerStore.load.bind(f.sellerStore);
    f.sellerStore.load = async (...args) => {
      if (closed) loadsAfterClose++;
      return load(...args);
    };
    const respond = f.sellerReceipts.service.respond.bind(
      f.sellerReceipts.service,
    );
    f.sellerReceipts.service.respond = async (value, ...args) => {
      if (
        parseReceiptChannelRequest(value).method === RECEIPT_CHANNEL_METHODS.GET
      )
        arrived();
      return respond(value, ...args);
    };
    try {
      assert.equal((await within(f.execute(true))).text, 'é😀');
      await within(lookup);
      await delay(RECEIPT_WORK.retryMs);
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
    const f = await nativeFreeReceiptFixture(true, { awaitPublication: false });
    let arrived = () => {};
    const lookup = new Promise<void>((resolve) => {
      arrived = resolve;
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
      }
      return load(...args);
    };
    const respond = f.sellerReceipts.service.respond.bind(
      f.sellerReceipts.service,
    );
    f.sellerReceipts.service.respond = async (value, ...args) => {
      if (
        parseReceiptChannelRequest(value).method === RECEIPT_CHANNEL_METHODS.GET
      )
        arrived();
      return respond(value, ...args);
    };
    try {
      assert.equal((await within(f.execute(true))).text, 'é😀');
      await within(lookup);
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
