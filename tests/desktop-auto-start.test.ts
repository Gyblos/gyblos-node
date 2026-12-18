// Fresh synthetic profiles and local ports exercise actual initialization and spending guards.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import test from 'node:test';

import { prepareDesktopBuyer } from '@gyblos/buyer/desktop-startup';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { DEVNET, DEVNET_USDC, FILE_MODES } from '@gyblos/config';
import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { ManagedBuyer } from '@gyblos/desktop/x402-managed';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { BUYER_API, BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';

import { readBuyerConfig } from './support/buyer-config';
import { home, role } from './support/buyer-init';
import { devnetClient, devnetEnvironment } from './support/desktop-network';

function policy(): import('@gyblos/protocol/buyer-api').BuyerApiPolicy {
  return {
    version: BUYER_API.VERSION,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'qwen3-0.6b',
    maxTokens: 128,
    maxAtomic: '0',
    network: DEVNET,
    mint: DEVNET_USDC,
    payer: '11111111111111111111111111111111',
  };
}

void test('desktop creates private open settings with no spending cap and unrated prices once, preserving the existing home on restart', async () => {
  const f = await home();
  let roles = 0;
  const options = {
    environment: f.environment,
    prepareRole: async () => {
      roles++;
      return role();
    },
  };
  try {
    await prepareDesktopBuyer(options);
    const bytes = await readFile(f.path, 'utf8');
    const config = parseBuyerSelectionConfig(await readBuyerConfig(f.path));
    assert.deepEqual(config.sellers, []);
    assert.equal(config.discovery?.open, true);
    assert.ok(config.identity);
    assert.equal(config.request.maxAtomic, '0');
    assert.deepEqual(config.session, {
      depositAtomic: '1000000',
      renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      lifetimeMs: 85_800_000,
      withdrawDelaySeconds: 900,
      automaticChannels: true,
    });
    assert.deepEqual(config.request.priceCeilings, {
      inputAtomicPerMtok: '0',
      outputAtomicPerMtok: '0',
    });
    assert.equal(
      (await stat(f.path)).mode & FILE_MODES.permissionMask,
      FILE_MODES.privateFile,
    );
    await prepareDesktopBuyer(options);
    assert.equal(roles, 1);
    assert.equal(await readFile(f.path, 'utf8'), bytes);
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});
void test('desktop leaves invalid existing settings intact for runtime validation', async () => {
  const f = await home();
  try {
    await mkdir(dirname(f.path), {
      recursive: true,
      mode: FILE_MODES.privateDirectory,
    });
    await writeFile(f.path, 'invalid synthetic settings', {
      mode: FILE_MODES.privateFile,
    });
    await prepareDesktopBuyer({
      environment: f.environment,
      prepareRole: async () => {
        throw new Error('must not prepare');
      },
    });
    assert.equal(await readFile(f.path, 'utf8'), 'invalid synthetic settings');
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});
void test('desktop optional relay token never inherits operator financial variables or home', () => {
  const environment = devnetEnvironment('/synthetic-profile', undefined, {
    GYBLOS_HOME: '/other',
    GYBLOS_RELAY_TOKEN: 'secret',
    GYBLOS_RPC_URL: 'https://not-used.invalid',
    GYBLOS_SESSION_ENABLED: '1',
  });
  assert.deepEqual(environment, {
    GYBLOS_HOME: '/synthetic-profile',
    [BUYER_SIDECAR.NETWORK_ENVIRONMENT]: 'devnet',
  });
  assert.throws(() => devnetEnvironment('/profile', 'bad\ntoken', {}));
});
function runtime(maxAtomic = '0') {
  let starts = 0;
  let closes = 0;
  let writes = 0;
  let saved: string | undefined;
  const budget = new X402Budget({
    read: async () => saved,
    write: async (text) => {
      writes++;
      saved = text;
    },
  });
  const checked = { ...policy(), maxAtomic };
  const client = devnetClient(budget, async () => Response.json(checked));
  const service = {
    start: async (maximum?: string) => {
      starts++;
      if (maximum !== undefined) {
        Object.assign(checked, {
          maxAtomic: maximum,
          depositAtomic: '1000000',
          lifetimeMs: 3600000,
          policyId: '00000000-0000-4000-8000-000000000002',
        });
      }
      return {
        url: 'http://127.0.0.1:8090/v1/chat/completions',
        token: 'synthetic-private-token',
      };
    },
    stop: async () => {},
    close: async () => {
      closes++;
    },
  };
  const buyer = automaticBuyer(service, client, budget);
  return {
    buyer,
    budget,
    client,
    service,
    checked,
    starts: () => starts,
    closes: () => closes,
    writes: () => writes,
  };
}
void test('automatic startup coalesces requests, connects once and enables free chat with zero permission', async () => {
  const r = runtime();
  await Promise.all([r.buyer.start(), r.buyer.start()]);
  assert.equal(r.starts(), 1);
  assert.equal(r.client.policy()?.maxAtomic, '0');
  const s = await r.budget.summary();
  assert.equal(s.active, true);
  assert.equal(s.limitAtomic, '0');
  await r.buyer.start();
  assert.equal(r.starts(), 1);
  await r.buyer.close();
  assert.equal(r.closes(), 1);
  await assert.rejects(r.buyer.start());
});
void test('automatic startup never authorizes a positive policy or clears uncertain spending', async () => {
  const paid = runtime('1');
  await paid.buyer.start();
  assert.equal((await paid.budget.summary()).active, false);
  await paid.buyer.close();
  const pending = runtime();
  await pending.budget.authorize(pending.checked, '0');
  await pending.budget.reserve('unfinished');
  const before = pending.writes();
  await assert.rejects(pending.buyer.start());
  assert.equal(pending.writes(), before);
  assert.equal((await pending.budget.summary()).blocked, true);
  await pending.buyer.close();
});

void test('closing automatic startup ignores late readiness and waits for real worker exit', async () => {
  class Worker extends EventEmitter {
    killed = 0;
    messages: string[] = [];
    kill() {
      this.killed++;
    }
    postMessage(message: string) {
      this.messages.push(message);
    }
  }
  const worker = new Worker();
  const r = runtime();
  const managed = new ManagedBuyer(
    () => worker,
    () => r.client.disconnect(),
  );
  const buyer = automaticBuyer(
    {
      start: () => managed.start('/synthetic-profile'),
      stop: () => managed.stop(),
      close: () => managed.close(),
    },
    r.client,
    r.budget,
  );
  const start = buyer.start();
  const rejected = assert.rejects(start);
  // Let budget loading finish before simulating an in-flight utility.
  await new Promise<void>((resolve) => setImmediate(resolve));
  let ended = false;
  const closing = buyer.close().then(() => {
    ended = true;
  });
  worker.emit('spawn');
  worker.emit('message', {
    kind: BUYER_SIDECAR.READY,
    url: 'http://127.0.0.1:8090/v1/chat/completions',
    token: 'synthetic-private-bearer',
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(ended, false);
  worker.emit('exit', 0);
  await closing;
  await rejected;
  assert.equal(r.client.policy(), null);
  assert.equal((await r.budget.summary()).active, false);
});
void test('automatic startup preserves a pre-existing active permission without another write', async () => {
  const r = runtime();
  await r.budget.authorize(r.checked, '0');
  const before = await r.budget.summary();
  const writes = r.writes();
  await r.buyer.start();
  assert.deepEqual(await r.budget.summary(), before);
  assert.equal(r.writes(), writes);
  await r.buyer.close();
});
void test('cancelled desktop preparation does not create selection or prepare identity', async () => {
  const f = await home();
  let roles = 0;
  try {
    await assert.rejects(
      prepareDesktopBuyer({
        environment: f.environment,
        signal: AbortSignal.abort(),
        prepareRole: async () => {
          roles++;
          return role();
        },
      }),
    );
    assert.equal(roles, 0);
    await assert.rejects(readFile(f.path));
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

void test('explicit restart after a clean utility exit renews only the zero permission for the new policy', async () => {
  const r = runtime();
  await r.buyer.start();
  const first = await r.budget.summary();
  r.client.disconnect();
  r.checked.policyId = '00000000-0000-4000-8000-000000000002';
  await r.buyer.start();
  assert.equal(r.starts(), 2);
  const next = await r.budget.summary();
  assert.equal(next.policy?.policyId, r.client.policy()?.policyId);
  assert.notEqual(next.sessionId, first.sessionId);
  assert.equal(next.limitAtomic, '0');
  assert.deepEqual(next.records, first.records);
  await r.buyer.close();
});
void test('a new app process rebinds a clean free permission but preserves a paid one', async () => {
  const r = runtime();
  await r.budget.authorize(
    { ...r.checked, policyId: '00000000-0000-4000-8000-000000000002' },
    '0',
  );
  await r.buyer.start();
  assert.equal(
    (await r.budget.summary()).policy?.policyId,
    r.client.policy()?.policyId,
  );
  await r.buyer.close();
  const paid = runtime();
  await paid.budget.authorize({ ...paid.checked, maxAtomic: '1' }, '1');
  const before = await paid.budget.summary();
  await paid.buyer.start();
  assert.deepEqual(await paid.budget.summary(), before);
  await paid.buyer.close();
});

void test('desktop updates the owned buyer and retires only its empty automatic chat budget', async () => {
  const r = runtime();
  await r.buyer.start();
  const first = r.client.policy()!;
  await r.buyer.configure('10000', first.policyId);
  const upgraded = r.client.policy()!;
  assert.equal(upgraded.maxAtomic, '10000');
  assert.notEqual(upgraded.policyId, first.policyId);
  assert.equal((await r.budget.summary()).active, false);
  assert.equal(r.starts(), 2);
  await assert.rejects(r.buyer.configure('20000', first.policyId));
  assert.deepEqual(r.client.policy(), upgraded);
  await r.budget.authorize(upgraded, '20000');
  await assert.rejects(r.buyer.configure('20000', upgraded.policyId));
  assert.equal((await r.budget.summary()).limitAtomic, '20000');
  assert.equal(r.starts(), 2);
  await r.buyer.close();
});
void test('an externally connected buyer cannot rewrite the desktop profile', async () => {
  const r = runtime();
  await r.buyer.start();
  await r.client.connect(
    'http://127.0.0.1:8100/v1/chat/completions',
    'another-private-token',
  );
  await assert.rejects(r.buyer.configure('100', r.client.policy()!.policyId));
  assert.equal(r.starts(), 1);
  await r.buyer.close();
});
void test('changing the channel setting cannot strand an active chat budget by restarting the buyer', async () => {
  const r = runtime('500');
  let idleChecks = 0;
  let budgetWrites = 0;
  const buyer = automaticBuyer(
    {
      ...r.service,
      stopWhenIdle: async () => {
        idleChecks++;
        return true;
      },
      setWhenExhausted: async () => {
        budgetWrites++;
      },
    },
    r.client,
    r.budget,
  );
  await buyer.start();
  await r.budget.authorize(r.checked, '1000');
  const before = await r.budget.summary();
  await assert.rejects(
    async () =>
      buyer.configureWhenExhausted(
        { mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE, budgetAtomic: '2000000' },
        r.checked.policyId,
      ),
    /Finish the current chat budget/,
  );
  assert.deepEqual(await r.budget.summary(), before);
  assert.equal(r.starts(), 1);
  assert.equal(idleChecks, 0);
  assert.equal(budgetWrites, 0);
  await buyer.close();
});
void test('a buyer without channel terms refuses the exhausted-channel setting before stopping its listener', async () => {
  const r = runtime();
  Reflect.deleteProperty(r.checked, 'depositAtomic');
  let stopped = false;
  const buyer = automaticBuyer(
    {
      ...r.service,
      stopWhenIdle: async () => {
        stopped = true;
        return true;
      },
      setWhenExhausted: async () => {},
    },
    r.client,
    r.budget,
  );
  await buyer.start();
  await assert.rejects(
    async () =>
      buyer.configureWhenExhausted(
        { mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE, budgetAtomic: '2000000' },
        r.checked.policyId,
      ),
    /paid buyer managed by this app/,
  );
  assert.equal(stopped, false);
  assert.equal(r.starts(), 1);
  await buyer.close();
});
