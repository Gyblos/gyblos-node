import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { test, type TestContext } from 'node:test';

import { runBuyerSidecar } from '@gyblos/buyer/desktop-service';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { DEVNET, DEVNET_USDC, LOCALHOST } from '@gyblos/config';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { ManagedBuyer } from '@gyblos/desktop/x402-managed';
import { X402_ACTION } from '@gyblos/desktop/x402-model';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import {
  ENGINE_DONE_REASONS,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';

import { devnetClient } from './support/desktop-network';

const TOKEN = 'synthetic-desktop-operator-token';
const PAYER = '11111111111111111111111111111111';
const SELLER = {
  owner: PAYER,
  nodeId: 'ab'.repeat(32),
  inputAtomicPerMtok: '1',
  outputAtomicPerMtok: '1',
  modelId: 'synthetic',
  variant: null,
  quantization: null,
  contextTokens: 128,
  expiresAt: Number.MAX_SAFE_INTEGER,
};

function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

function desktop(t: TestContext, stopMs = 5_000, mayKill = false) {
  const drain = gate();
  const answer = gate();
  const buyers: { alive: boolean }[] = [];
  const questions: string[] = [];
  let slowAnswer = false;
  let port = 0;
  const fork = () => {
    const worker = new EventEmitter();
    let receive = (_event: { data: unknown }) => {};
    const buyer = { alive: true };
    buyers.push(buyer);
    const leave = (code: number) => {
      if (!buyer.alive) return;
      buyer.alive = false;
      worker.emit('exit', code);
    };
    void runBuyerSidecar(
      {
        on: (_event, listener) => {
          receive = listener;
        },
        postMessage: (message) =>
          setImmediate(() => worker.emit('message', message)),
      },
      async () => {
        const http = await startFreeBuyerHttp(
          async (input) => {
            questions.push(input.messages.at(-1)?.content ?? '');
            if (slowAnswer) await answer.opened;
            return {
              text: 'Synthetic answer',
              usage: { inputTokens: 4, outputTokens: 2 },
              finishReason: ENGINE_DONE_REASONS.STOP,
              execution: OFFER_PRICING_KINDS.FREE,
            };
          },
          {
            selection: {
              modelId: 'synthetic',
              variant: null,
              quantization: null,
            },
            maxTokens: 8,
          },
          {
            port,
            token: TOKEN,
            desktopPolicy: {
              network: DEVNET,
              mint: DEVNET_USDC,
              payer: PAYER,
              maxAtomic: '0',
              depositAtomic: '1000000',
              lifetimeMs: 3_600_000,
            },
          },
        );
        port = Number(new URL(http.url).port);
        return {
          ...http,
          close: async () => {
            await http.close();
            await drain.opened;
          },
        };
      },
      async () => TOKEN,
      leave,
    );
    setImmediate(() => worker.emit('spawn'));
    return Object.assign(worker, {
      postMessage: (data: unknown) => setImmediate(() => receive({ data })),
      kill: () => {
        assert.ok(mayKill, 'the buyer was killed');
        leave(0);
      },
    });
  };
  let saved: string | undefined;
  const budget = new X402Budget({
    read: async () => saved,
    write: async (text) => {
      saved = text;
    },
  });
  const client = devnetClient(budget);
  const managed = new ManagedBuyer(
    fork,
    () => client.disconnect(),
    5_000,
    stopMs,
  );
  const restart = () => {
    if (!client.policy()) void app.start().catch(() => {});
  };
  const app = automaticBuyer(
    {
      start: () => managed.start('/tmp/synthetic-buyer-home'),
      stop: () => managed.stop(),
      stopWhenIdle: () => managed.stopWhenIdle(restart),
      retireWhenIdle: () => managed.retireWhenIdle(restart),
      setMaxChannels: async () => {},
      setChannelTerms: async () => {},
      setPayer: async () => {},
      close: () => managed.close(),
    },
    client,
    budget,
  );
  t.after(async () => {
    answer.open();
    drain.open();
    await client.close();
    await app.close();
  });
  return {
    app,
    budget,
    client,
    managed,
    buyers,
    questions,
    drain,
    answer,
    holdAnswers: () => {
      slowAnswer = true;
    },
    port: () => port,
  };
}

async function intruder(t: TestContext, port: number) {
  const received: string[] = [];
  const server = createServer((request, response) => {
    received.push(`${request.url} ${request.headers.authorization ?? ''}`);
    response.writeHead(401).end();
  });
  const close = async () => {
    server.closeAllConnections();
    if (server.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  t.after(close);
  const deadline = Date.now() + 5_000;
  while (!server.listening) {
    assert.ok(Date.now() < deadline, 'the buyer never freed its port');
    await new Promise<void>((resolve) => {
      server.once('error', () => setTimeout(resolve, 1));
      server.listen(port, LOCALHOST, resolve);
    });
    server.removeAllListeners('error');
  }
  return { received, close };
}

const everyRequest = ({ client }: ReturnType<typeof desktop>) =>
  Promise.allSettled([
    client.manageApiKeys(),
    client.agentEndpoint(),
    client.walletBalance(PAYER),
    client.inspectChannel(SELLER),
    client.prepareChannel(SELLER),
    client.send('asked-while-stopping', 'asked while stopping'),
  ]);

type App = ReturnType<typeof desktop>['app'];
const CHANGES: Record<
  string,
  (app: App, policyId: string) => Promise<unknown>
> = {
  'a channel setting': (app, policyId) =>
    app.configureWhenExhausted({ maxChannels: 3 }, policyId),
  'the paying wallet': (app) => app.rebindPayer(PAYER),
  'a withdraw': (app) => app.recover(async () => 'step'),
};

for (const [name, change] of Object.entries(CHANGES))
  void test(`the app forgets the buyer as soon as it agrees to stop for ${name}`, async (t) => {
    const r = desktop(t);
    await r.app.start();
    const changing = change(r.app, r.client.policy()!.policyId);
    const other = await intruder(t, r.port());
    await everyRequest(r);
    assert.deepEqual(other.received, []);
    assert.equal(r.client.policy(), null);
    assert.equal((await r.budget.summary()).blocked, false);
    assert.deepEqual(r.questions, []);
    await other.close();
    r.drain.open();
    await changing;
    assert.deepEqual(r.buyers, [{ alive: false }, { alive: true }]);
    assert.ok(r.client.policy());
    await r.client.send('asked-after', 'asked after');
    assert.deepEqual(r.questions, ['asked after']);
  });

void test('the app forgets the buyer as soon as it agrees to retire', async (t) => {
  const r = desktop(t);
  await r.app.start();
  const retiring = r.app.retire();
  const other = await intruder(t, r.port());
  await everyRequest(r);
  assert.deepEqual(other.received, []);
  assert.equal((await r.budget.summary()).blocked, false);
  await other.close();
  r.drain.open();
  assert.equal(await retiring, true);
  assert.deepEqual(r.buyers, [{ alive: false }]);
  assert.deepEqual(r.questions, []);
});

void test('a buyer that is answering keeps its connection, and the answer arrives once', async (t) => {
  const r = desktop(t);
  await r.app.start();
  r.holdAnswers();
  const reply = r.client.send('running', 'a running question');
  const started = Date.now();
  while (!r.questions.length && Date.now() - started < 5_000)
    await new Promise((resolve) => setTimeout(resolve, 5));
  const policyId = r.client.policy()!.policyId;
  await assert.rejects(
    r.app.configureWhenExhausted({ maxChannels: 3 }, policyId),
  );
  await assert.rejects(r.app.rebindPayer(PAYER));
  await assert.rejects(r.app.recover(async () => 'step'));
  assert.equal(await r.app.retire(), false);
  assert.equal(r.client.policy()?.policyId, policyId);
  r.answer.open();
  assert.equal((await reply).text, 'Synthetic answer');
  assert.deepEqual(r.questions, ['a running question']);
  assert.deepEqual(r.buyers, [{ alive: true }]);
});

void test('a question sent while the buyer is asked to stop never runs and is not left in doubt', async (t) => {
  const r = desktop(t);
  await r.app.start();
  const contents = {};
  const frame = {};
  const handle = createX402Handlers(
    r.client,
    r.budget,
    { contents, mainFrame: () => frame, destroyed: () => false },
    async () => assert.fail('nothing is opened'),
    r.app,
  );
  const ask = (id: string) =>
    handle({ sender: contents, senderFrame: frame }, [
      { action: X402_ACTION.SEND, id, prompt: id },
    ]);
  const retiring = r.app.retire();
  const refused = [await ask('at-once')];
  const other = await intruder(t, r.port());
  refused.push(await ask('with-the-port-free'));
  assert.deepEqual(other.received, []);
  await other.close();
  r.drain.open();
  assert.equal(await retiring, true);
  for (const { reply, error, summary } of refused) {
    assert.equal(reply, undefined);
    assert.equal(error, 'Wait for the buyer settings to finish updating.');
    assert.equal(summary.blocked, false);
    assert.ok(!summary.uncertain);
  }
  assert.deepEqual(r.questions, []);
});

void test('a buyer that takes too long to stop is replaced once it is gone, never beside it', async (t) => {
  const r = desktop(t, 500);
  await r.app.start();
  const policyId = r.client.policy()!.policyId;
  await assert.rejects(
    r.app.configureWhenExhausted({ maxChannels: 3 }, policyId),
    /Wait for the current buyer request to finish/,
  );
  const other = await intruder(t, r.port());
  await everyRequest(r);
  assert.deepEqual(other.received, []);
  const back = r.app.start();
  await other.close();
  assert.deepEqual(r.buyers, [{ alive: true }]);
  r.drain.open();
  await back;
  assert.deepEqual(r.buyers, [{ alive: false }, { alive: true }]);
  assert.ok(r.client.policy());
});

void test('a buyer that agreed to stop and never leaves does not block the next one', async (t) => {
  const r = desktop(t, 50, true);
  await r.app.start();
  const policyId = r.client.policy()!.policyId;
  await assert.rejects(
    r.app.configureWhenExhausted({ maxChannels: 3 }, policyId),
    /Wait for the current buyer request to finish/,
  );
  assert.deepEqual(r.buyers, [{ alive: true }]);
  await Promise.race([
    r.app.start(),
    new Promise((_resolve, reject) =>
      setTimeout(reject, 3_000, new Error('the next buyer never started')),
    ),
  ]);
  assert.deepEqual(r.buyers, [{ alive: false }, { alive: true }]);
  assert.ok(r.client.policy());
});

void test('quitting while the buyer retires starts no other buyer', async (t) => {
  const r = desktop(t, 200, true);
  await r.app.start();
  const retiring = r.app.retire();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const quitting = r.app.close();
  assert.equal(await retiring, false);
  const again = r.app.start().then(
    () => 'started',
    (error: Error) => error.message,
  );
  await quitting;
  assert.equal(await again, 'Local buyer is stopping');
  assert.deepEqual(r.buyers, [{ alive: false }]);
});

void test('a buyer that could not take the settings is forgotten before it is told to stop', async (t) => {
  const r = desktop(t);
  await r.app.start();
  r.drain.open();
  const changing = r.app.configure('10000', r.client.policy()!.policyId);
  const seen: boolean[] = [];
  const stop = r.managed.stop.bind(r.managed);
  t.mock.method(r.managed, 'stop', () => {
    seen.push(r.client.policy() === null);
    return stop();
  });
  await assert.rejects(changing, /could not apply the selected channel/);
  assert.deepEqual(seen, [true, true]);
});
