import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { FILE_MODES, HTTP_STATUS } from '@gyblos/config';
import { BUYER_IDLE_CLOSES } from '@gyblos/config/batch-session';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';

import { batchDeferred } from '../support/batch-deferred';
import { chatAnswerCount } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerChoice } from '../support/cli-e2e-cut-answer';
import {
  appOf,
  DEPOSIT,
  FIRST,
  keyOf,
  market,
  MODELS,
  route,
  SECOND,
} from '../support/cli-e2e-idle-switch';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const JOURNEY = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: 2 * CLI_E2E.caseMs,
};

void test(
  'with one deposit, Auto in the app switches between two models and closes one idle channel for each switch',
  JOURNEY,
  async () => {
    const made = await market([FIRST, SECOND], DEPOSIT, true);
    try {
      await made.buyer.start();
      const app = await appOf(made);
      let answered = 0n;
      for (const model of [FIRST, SECOND, FIRST, FIRST, SECOND]) {
        assert.equal(await app.auto(model), 'answered');
        answered++;
        assert.deepEqual(await made.open(), [model]);
        await made.settled(answered);
      }
      await app.close();
    } catch (error) {
      throw await made.explained(error);
    } finally {
      await made.host.close();
    }
  },
);

void test(
  'with two deposits, Auto in the app answers with four models and closes the least recently used channels',
  JOURNEY,
  async () => {
    const made = await market(MODELS, 2n * DEPOSIT, true);
    try {
      await made.buyer.start();
      const app = await appOf(made);
      for (const [index, model] of MODELS.entries()) {
        assert.equal(await app.auto(model), 'answered');
        assert.deepEqual(
          new Set(await made.open()),
          new Set(MODELS.slice(Math.max(0, index - 1), index + 1)),
        );
        await made.settled(BigInt(index + 1));
        await made.host.advance(1000);
      }
      await app.close();
    } catch (error) {
      throw await made.explained(error);
    } finally {
      await made.host.close();
    }
  },
);

void test(
  'with one deposit, the terminal chat without a seller answers with a second model',
  JOURNEY,
  async () => {
    const made = await market([FIRST, SECOND], DEPOSIT, false);
    const { buyer } = made;
    try {
      const chat = () =>
        buyer.run(['buyer', 'chat'], ['synthetic question', '/exit']);
      const first = await chat();
      assert.equal(chatAnswerCount(first.stdout), 1, first.stderr);
      const config = parseBuyerSelectionConfig(
        parseBuyerConfigToml(await readFile(buyer.configPath, 'utf8')),
      );
      config.request.selection = route(SECOND).selection;
      await writeFile(buyer.configPath, serializeBuyerConfigDocument(config), {
        mode: FILE_MODES.privateFile,
      });
      const second = await chat();
      assert.equal(second.code, 0, second.stderr);
      assert.equal(chatAnswerCount(second.stdout), 1, second.stderr);
      assert.deepEqual(await made.open(), [SECOND]);
      await made.settled(2n);
    } catch (error) {
      throw await made.explained(error);
    } finally {
      await made.host.close();
    }
  },
);

void test(
  'with one deposit, an API key that names only the model switches between two models',
  JOURNEY,
  async () => {
    const made = await market([FIRST, SECOND], DEPOSIT, true);
    try {
      await made.buyer.start();
      const ask = await keyOf(made);
      for (const [index, model] of [FIRST, SECOND, FIRST].entries()) {
        assert.equal(await ask(model), 200);
        assert.deepEqual(await made.open(), [model]);
        await made.settled(BigInt(index + 1));
      }
      const limited = await keyOf(made, '0.00001');
      assert.notEqual(await limited(SECOND), 200);
      assert.deepEqual(await made.open(), [FIRST]);
      await made.settled(3n);
    } catch (error) {
      throw await made.explained(error);
    } finally {
      await made.host.close();
    }
  },
);

const OFFSETS_MS = [0, 400, 1200];
void test(
  'an API key and the app that want the channel of each other at once lose no money, and the next questions are answered',
  JOURNEY,
  async (t) => {
    const made = await market([FIRST, SECOND], DEPOSIT, true);
    try {
      await made.buyer.start();
      const app = await appOf(made);
      const key = await keyOf(made);
      let answered = 0n;
      for (const offset of OFFSETS_MS) {
        assert.equal(await key(FIRST), 200);
        const [second, first] = await Promise.all([
          app.auto(SECOND),
          delay(offset).then(() => key(FIRST)),
        ]);
        t.diagnostic(JSON.stringify({ offset, first, second }));
        const ends = [first === 200, second === 'answered'];
        assert.ok(ends.includes(true));
        answered += 1n + BigInt(ends.filter(Boolean).length);
        await made.settled(answered);
        assert.equal((await made.open()).length, 1);
      }
      await app.close();
    } catch (error) {
      throw await made.explained(error);
    } finally {
      await made.host.close();
    }
  },
);

const BUSY_MS = 20_000;
void test(
  'the idle channel of a seller that answers another buyer is closed once that seller has a free turn',
  JOURNEY,
  async () => {
    const made = await market([FIRST, SECOND], DEPOSIT, true);
    const { host, sellers, buyer, hold } = made;
    try {
      const other = await host.buyer([sellers[0]!], (config) => {
        config.request.selection = route(FIRST).selection;
      });
      await buyer.start();
      await other.start();
      const app = await appOf(made);
      assert.equal(await app.auto(FIRST), 'answered');
      const before = sellers[0]!.generations();
      const long = batchDeferred<void>();
      hold(long.promise);
      const answering = other.ask('long question').then(
        ({ status }) => status,
        () => undefined,
      );
      await cliE2eUntil(
        async () => sellers[0]!.generations() > before || undefined,
        () => other.current().stderr() || undefined,
        'the long answer has started',
      );
      hold(Promise.resolve());
      const free = setTimeout(() => long.resolve(), BUSY_MS);
      assert.equal(await app.auto(SECOND), 'answered');
      clearTimeout(free);
      long.resolve();
      assert.equal(await answering, 200);
      assert.deepEqual(await made.open(), [SECOND]);
      await made.settled(2n);
      await app.close();
    } catch (error) {
      throw await made.explained(error);
    } finally {
      await host.close();
    }
  },
);

void test(
  'with an empty wallet, a chosen seller and an API key refuse at once and do not restart each other',
  JOURNEY,
  async (t) => {
    const made = await market([FIRST, SECOND], 0n, true, {
      CLI_E2E_CHAIN_READ_MS: '300',
    });
    const { buyer, sellers, noted } = made;
    try {
      await buyer.start();
      const key = await keyOf(made);
      const reads = async () => (await buyer.chainLog()).split('\n').length;
      const chosen = { ...sellerChoice(sellers[0]!), modelId: FIRST };
      const { paymentRequired } = HTTP_STATUS;
      for (const offset of [0, 200, 300]) {
        const before = await reads();
        const started = performance.now();
        const ends = await Promise.all([
          delay(offset).then(() =>
            noted(
              `chosen ${FIRST}`,
              buyer
                .ask('synthetic question', chosen)
                .then(({ status }) => status),
            ),
          ),
          key(SECOND),
        ]);
        assert.ok(performance.now() - started < CLI_E2E.stepMs / 4);
        const used = (await reads()) - before;
        t.diagnostic(`${offset} ms later: ${used} chain reads`);
        assert.ok(used < 60, String(used));
        assert.deepEqual(ends, [paymentRequired, paymentRequired]);
      }
      assert.deepEqual(await made.open(), []);
    } catch (error) {
      throw await made.explained(error);
    } finally {
      await made.host.close();
    }
  },
);

const LAST = BUYER_IDLE_CLOSES.maxCloses + 1;
const turn = (index: number) => (index % 2 === 0 ? FIRST : SECOND);
for (const byKey of [false, true])
  void test(
    byKey
      ? 'an API key at its limit closes nothing, and the app still switches'
      : 'the switches of a person in the app have no limit',
    JOURNEY,
    async () => {
      const made = await market([FIRST, SECOND], DEPOSIT, true);
      try {
        await made.buyer.start();
        const app = await appOf(made);
        const key = await keyOf(made);
        for (let index = 0; index < LAST; index++)
          if (byKey) assert.equal(await key(turn(index)), HTTP_STATUS.ok);
          else assert.equal(await app.auto(turn(index)), 'answered');
        if (byKey) {
          assert.equal(await key(turn(LAST)), HTTP_STATUS.paymentRequired);
          assert.deepEqual(await made.open(), [turn(LAST - 1)]);
        }
        assert.equal(await app.auto(turn(LAST)), 'answered');
        assert.deepEqual(await made.open(), [turn(LAST)]);
        await made.settled(BigInt(LAST + 1));
        await app.close();
      } catch (error) {
        throw await made.explained(error);
      } finally {
        await made.host.close();
      }
    },
  );
