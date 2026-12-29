import assert from 'node:assert/strict';
import { test } from 'node:test';

import { shownListings } from '@gyblos/desktop/catalog-shown';
import {
  CATALOG_STATE,
  emptyCatalog,
  NETWORK_CATALOG,
  parseNetworkCatalog,
  type AnnouncedModel,
} from '@gyblos/node/catalog-model';

const START = 1_800_000_000_000;
const MODEL = 'synthetic-shown-model';

function paid(
  offer: string,
  expiresAt: number,
  more: Partial<AnnouncedModel> = {},
): AnnouncedModel {
  return {
    offerId: offer.repeat(64),
    sellerFingerprint: 'a'.repeat(64),
    modelId: MODEL,
    variant: null,
    quantization: null,
    contextTokens: 4096,
    announcements: 1,
    expiresAt,
    free: false,
    inputAtomicPerMtok: '1000',
    outputAtomicPerMtok: '2000',
    ...more,
  };
}
function free(expiresAt: number): AnnouncedModel {
  return {
    modelId: MODEL,
    variant: null,
    quantization: null,
    contextTokens: 4096,
    announcements: 1,
    expiresAt,
    free: true,
    inputAtomicPerMtok: '0',
    outputAtomicPerMtok: '0',
  };
}
function menu() {
  let clock = START;
  const shown = shownListings(() => clock);
  return {
    at(seconds: number) {
      clock = START + seconds * 1000;
    },
    see(models: AnnouncedModel[], readAt = clock, query = '') {
      const result = shown({
        state: models.length ? CATALOG_STATE.READY : CATALOG_STATE.EMPTY,
        query,
        checkedAt: readAt,
        models,
        truncated: false,
      });
      assert.deepEqual(parseNetworkCatalog(result, query), result);
      return result.models.filter((row) => row.expiresAt > clock);
    },
    fail: () =>
      shown(emptyCatalog(CATALOG_STATE.ERROR)).models.filter(
        (row) => row.expiresAt > clock,
      ),
  };
}

void test('a listed seller stays in the menu between its listing and the next list read', () => {
  const list = menu();
  const row = paid('1', START + 15_000);
  assert.equal(list.see([row]).length, 1);
  list.at(20);
  assert.equal(list.see([], START).length, 1);
});

void test('one list read without a seller, or a failed one, does not take it off the menu', () => {
  const list = menu();
  list.see([paid('1', START + 25_000), free(START + 25_000)]);
  list.at(31);
  assert.equal(list.see([]).length, 2);
  list.at(40);
  assert.equal(list.fail().length, 2);
  list.at(62);
  assert.equal(list.see([paid('1', START + 100_000)]).length, 2);
});

void test('a seller that left goes off the menu', () => {
  const list = menu();
  list.see([paid('1', START + 25_000)]);
  for (const seconds of [31, 62]) {
    list.at(seconds);
    list.see([]);
  }
  list.at(
    (2 * (NETWORK_CATALOG.REFRESH_MS + NETWORK_CATALOG.REQUEST_MS)) / 1000,
  );
  assert.deepEqual(list.see([]), []);
  assert.deepEqual(list.fail(), []);
});

void test('a seller listed at another price leaves no row at the old one', () => {
  const list = menu();
  list.see([paid('1', START + 25_000)]);
  list.at(31);
  const next = paid('2', START + 90_000, { inputAtomicPerMtok: '3000' });
  assert.deepEqual(
    list.see([next]).map((row) => row.offerId),
    [next.offerId],
  );
});

void test('a free listing that turned paid is not still shown as free', () => {
  const list = menu();
  list.see([free(START + 25_000)]);
  list.at(31);
  assert.deepEqual(
    list.see([paid('1', START + 90_000)]).map((row) => row.free),
    [false],
  );
});

void test('a search does not deny a seller the menu still shows, and adds nothing to the menu', () => {
  const list = menu();
  list.see([paid('1', START + 60_000)]);
  list.at(10);
  assert.equal(list.see([], START + 10_000, MODEL).length, 1);
  assert.deepEqual(list.see([], START + 10_000, 'synthetic-other'), []);
  const found = paid('3', START + 60_000, {
    sellerFingerprint: 'b'.repeat(64),
  });
  assert.equal(list.see([found], START + 10_000, MODEL).length, 2);
  assert.equal(list.see([paid('1', START + 60_000)], START).length, 1);
});

void test('listings kept from an earlier read leave room for the ones listed now', () => {
  const list = menu();
  const rows = (first: number, count: number) =>
    Array.from({ length: count }, (_, index) =>
      paid('1', START + 100_000, {
        offerId: String(first + index).padStart(64, '0'),
        sellerFingerprint: String(first + index).padStart(64, '0'),
      }),
    );
  list.see(rows(0, 40));
  list.at(31);
  const now = rows(100, 40);
  const shown = new Set(list.see(now).map((row) => row.offerId));
  assert.equal(shown.size, NETWORK_CATALOG.MAX_MODELS);
  assert.ok(now.every((row) => shown.has(row.offerId)));
});

void test('a verified profile exclusion immediately removes a retained menu row', () => {
  const model = paid('1', START + 25_000);
  let compatible = true;
  const show = shownListings(
    () => START,
    () => compatible,
  );
  const menu = {
    ...emptyCatalog(CATALOG_STATE.READY),
    checkedAt: START,
    models: [model],
  };
  assert.equal(show(menu).models.length, 1);
  compatible = false;
  assert.deepEqual(
    show({ ...menu, state: CATALOG_STATE.EMPTY, models: [] }).models,
    [],
  );
});
