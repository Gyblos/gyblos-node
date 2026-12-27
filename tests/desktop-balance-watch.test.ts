import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { MAINNET_RPC_URL } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import {
  addingFunds,
  watchBalance,
  whenVisible,
} from '@gyblos/desktop/balance-watch';
import { buyerSolBalance, buyerUsdcBalance } from '@gyblos/node/buyer-funding';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const CALLS_PER_READ = 4;
const GENESIS = 'getGenesisHash';
const PAYER = '11111111111111111111111111111111';
const mainnet = solanaChain(SOLANA_NETWORKS.MAINNET);

class Page extends EventTarget {
  hidden = false;
  show(visible: boolean) {
    this.hidden = !visible;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

function watched(t: TestContext, hidden = false) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = new Page();
  page.hidden = hidden;
  const view = new EventTarget();
  const wallet = { atomic: '1000000' };
  let calls = 0;
  let running = 0;
  let budgeted = 0;
  let held: Promise<void> | undefined;
  const seen: (string | null)[] = [];
  const chain = async (_url: string, init: RequestInit) => {
    calls++;
    await held;
    const { id, method }: { id: string; method: string } = JSON.parse(
      String(init.body),
    );
    if (method !== GENESIS) budgeted++;
    const info = {
      owner: PAYER,
      mint: mainnet.usdc,
      state: 'initialized',
      tokenAmount: { amount: wallet.atomic },
    };
    const value = {
      lamports: 7_000_000,
      owner: TOKEN_PROGRAM_ADDRESS,
      executable: false,
      data: { program: 'spl-token', parsed: { type: 'account', info } },
    };
    const result =
      method === GENESIS ? mainnet.genesis : { context: { slot: 1 }, value };
    return Response.json({ jsonrpc: '2.0', id, result });
  };
  const stop = watchBalance(
    async () => {
      running++;
      const [usdc] = await Promise.all([
        buyerUsdcBalance(PAYER, MAINNET_RPC_URL, mainnet.usdc, chain),
        buyerSolBalance(PAYER, MAINNET_RPC_URL, mainnet.usdc, chain),
      ]);
      running--;
      seen.push(usdc);
      return usdc;
    },
    page,
    view,
  );
  t.after(stop);
  const settle = async () => {
    await turn();
    while (running > 0 && !held) await turn();
    await turn();
  };
  return {
    page,
    wallet,
    seen,
    settle,
    stop,
    budgeted: () => budgeted,
    focus: () => view.dispatchEvent(new Event('focus')),
    blur: () => view.dispatchEvent(new Event('blur')),
    hold() {
      let release = () => {};
      held = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        held = undefined;
        release();
      };
    },
    async pass(ms: number) {
      const before = calls;
      for (let spent = 0; spent < ms; spent += SECOND) {
        t.mock.timers.tick(SECOND);
        await settle();
      }
      return (calls - before) / CALLS_PER_READ;
    },
  };
}

void test('a visible window reads the balance every five minutes', async (t) => {
  const { pass, seen } = watched(t);
  assert.equal(await pass(5 * MINUTE - SECOND), 0);
  assert.equal(await pass(SECOND), 1);
  assert.equal(seen[0], '1000000');
});

void test('an hour with the window visible makes 12 reads, 24 calls of the proxy budget', async (t) => {
  const { budgeted, pass } = watched(t);
  assert.equal(await pass(60 * MINUTE), 12);
  assert.equal(budgeted(), 24);
});

void test('a hidden window reads nothing, also with Add funds open', async (t) => {
  const { page, focus, pass } = watched(t);
  page.show(false);
  assert.equal(await pass(30 * MINUTE), 0);
  t.after(addingFunds());
  focus();
  assert.equal(await pass(30 * MINUTE), 0);
});

void test('coming back to the window reads the balance once and at once', async (t) => {
  const { page, blur, focus, pass, wallet, seen } = watched(t);
  page.show(false);
  await pass(5 * MINUTE);
  wallet.atomic = '3000000';
  page.show(true);
  focus();
  assert.equal(await pass(SECOND), 1);
  assert.deepEqual(seen, ['3000000']);
  focus();
  assert.equal(await pass(59 * SECOND), 0);
  blur();
  focus();
  assert.equal(await pass(SECOND), 1);
  assert.equal(await pass(5 * MINUTE), 1);
});

void test('a watch that starts while the window is hidden reads when it appears', async (t) => {
  const { page, focus, pass } = watched(t, true);
  assert.equal(await pass(5 * MINUTE), 0);
  page.show(true);
  focus();
  assert.equal(await pass(SECOND), 1);
  assert.equal(await pass(5 * MINUTE), 1);
});

void test('Add funds reads every five seconds and every five minutes after ten quiet minutes', async (t) => {
  const { pass } = watched(t);
  const close = addingFunds();
  assert.equal(await pass(10 * MINUTE - SECOND), 119);
  assert.equal(await pass(SECOND), 0);
  assert.equal(await pass(10 * MINUTE), 2);
  close();
  assert.equal(await pass(10 * MINUTE), 2);
});

void test('money that arrives keeps Add funds at five seconds for ten more minutes', async (t) => {
  const { pass, wallet } = watched(t);
  const close = addingFunds();
  await pass(9 * MINUTE);
  wallet.atomic = '2000000';
  assert.equal(await pass(10 * MINUTE), 120);
  assert.equal(await pass(6 * SECOND), 0);
  assert.equal(await pass(10 * MINUTE), 2);
  close();
});

void test('closing Add funds returns to one read every five minutes, and two open dialogs count as one', async (t) => {
  const { pass } = watched(t);
  const first = addingFunds();
  const second = addingFunds();
  assert.equal(await pass(MINUTE), 12);
  first();
  first();
  assert.equal(await pass(MINUTE), 12);
  second();
  assert.equal(await pass(5 * MINUTE), 1);
});

void test('reads never overlap, and a return during a slow read is read again', async (t) => {
  const { blur, focus, hold, pass, seen, settle, wallet } = watched(t);
  t.after(addingFunds());
  const release = hold();
  await pass(5 * SECOND);
  blur();
  focus();
  assert.equal(await pass(3 * SECOND), 0);
  wallet.atomic = '3000000';
  release();
  await settle();
  assert.equal(await pass(3 * SECOND), 1);
  assert.deepEqual(seen, ['3000000', '3000000']);
});

void test('a read that fails is not the last one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  t.after(
    watchBalance(
      () => {
        reads++;
        return Promise.reject(new Error('synthetic'));
      },
      new Page(),
      new EventTarget(),
    ),
  );
  for (let round = 0; round < 3; round++) {
    t.mock.timers.tick(5 * MINUTE);
    await turn();
  }
  assert.equal(reads, 3);
});

void test('switching windows without pause never reads more often than Add funds does', async (t) => {
  const { blur, focus, pass } = watched(t);
  let reads = 0;
  for (let second = 0; second < 60; second++) {
    blur();
    focus();
    reads += await pass(SECOND);
  }
  assert.ok(reads > 1 && reads <= 12, String(reads));
});

void test('a stopped watch reads nothing', async (t) => {
  const { page, focus, pass, stop } = watched(t);
  stop();
  t.after(addingFunds());
  page.show(true);
  focus();
  assert.equal(await pass(5 * MINUTE), 0);
});

void test('work waits for the window to be visible and can be cancelled', () => {
  const page = new Page();
  let runs = 0;
  const run = () => {
    runs++;
  };
  whenVisible(run, page);
  assert.equal(runs, 1);
  page.show(false);
  whenVisible(run, page);
  whenVisible(run, page)();
  page.show(false);
  assert.equal(runs, 1);
  page.show(true);
  page.show(false);
  page.show(true);
  assert.equal(runs, 2);
});

void test('the app keeps one watch and only the Add funds dialog speeds it up', async () => {
  const read = (file: string) =>
    readFile(new URL('../apps/desktop/src/' + file, import.meta.url), 'utf8');
  assert.equal(
    (await read('desktop-app.tsx')).split('useBalanceWatch(').length,
    2,
  );
  assert.match(
    await read('ui/BuyerFunding.tsx'),
    /export function AddFundsDialog\([\s\S]{0,200}useEffect\(\(\) => addingFunds\(\), \[\]\)/,
  );
});
