import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  chatAnswerCount,
  chatApprovals,
  chatQuestions,
} from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eFirstDay } from '../support/cli-e2e-first-day';
import {
  firstDayBuyer,
  firstDayFreeAnswer,
  firstDayListed,
} from '../support/cli-e2e-first-day-steps';
import { cliE2eGuide } from '../support/cli-e2e-guide';
import { cliE2eTokenizer } from '../support/cli-e2e-tokenizer';
import {
  chunk,
  COMPLETE,
  DONE,
  finish,
  HEADERS,
  listing,
  startFakeOpenAi,
  usage,
} from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const MODEL = 'qwen3.6-35b-a3b';
const UPSTREAM = 'Qwen/Qwen3.6-35B-A3B';
const THINKING_OFF = '"chat_template_kwargs":{"enable_thinking":false}';

async function startThinkingVllm() {
  const engine = await startFakeOpenAi(
    (response) => {
      const quiet = engine.seen.at(-1)!.body.includes(THINKING_OFF);
      response.writeHead(200, {
        ...HEADERS,
        'content-type': 'text/event-stream',
      });
      response.end(
        quiet
          ? COMPLETE
          : chunk('', { reasoning_content: 'hidden' }) +
              finish() +
              usage() +
              DONE,
      );
    },
    listing([UPSTREAM]),
  );
  return engine;
}

void test(
  'a new person sells from vLLM with only the commands of the guide, from an empty account to a paid answer',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.hostMs },
  async () => {
    const guide = await cliE2eGuide('sellers/vllm');
    const spanish = await cliE2eGuide('sellers/vllm.es');
    assert.deepEqual(spanish.commands, guide.commands);
    const engine = await startThinkingVllm();
    const tokenizer = await cliE2eTokenizer(undefined, MODEL);
    const seller = await cliE2eFirstDay(tokenizer.env);
    const address = { 'http://127.0.0.1:8000/v1': engine.base };
    const step = async (
      command: string,
      replace?: Record<string, string>,
      use?: Parameters<typeof seller.run>[1],
    ) => {
      const done = await seller.run(guide.words(command, replace), use);
      assert.equal(done.code, 0, `${command}\n${done.stdout}\n${done.stderr}`);
      return done.stdout;
    };
    try {
      guide.elsewhere('gyblos --version');
      await step(
        'gyblos seller init --engine openai --url http://127.0.0.1:8000/v1 --model qwen3.6-35b-a3b --upstream-model Qwen/Qwen3.6-35B-A3B --context-tokens 32768 --api-key-env none --daily-cap 200000 --per-buyer-cap 50000 --no-publish',
        address,
      );
      await seller.edit(
        /^engine = .*$/m,
        guide
          .setting('engine = ')
          .replace('http://127.0.0.1:8000/v1', engine.base),
      );
      await step('gyblos tokenizer --model qwen3.6-35b-a3b');
      const checked = await step(
        'gyblos config validate --config ~/.gyblos/config.toml',
        { '~/.gyblos/config.toml': seller.configPath },
      );
      assert.ok(checked.startsWith(`${seller.configPath}: OK `), checked);
      assert.match(checked, new RegExp(`^Offers: 1\\n.*${MODEL}`, 'm'));
      await step(
        'gyblos setup --role seller --mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        {},
        { env: { GYBLOS_RPC_URL: seller.registration.url } },
      );
      const role = await seller.role();
      seller.registration.confirms(role, { GYBLOS_HOME: seller.home });
      const ready = await step('gyblos doctor');
      assert.match(ready.trimEnd(), /Result: READY\S*.*$/);
      for (const shown of [role.nodeId, role.owner, role.facilitator])
        assert.ok(ready.includes(shown), ready);

      guide.words('gyblos seller service install');
      await seller.install();
      assert.match(await step('gyblos seller status'), /Result: RUNNING/);
      guide.words('gyblos seller service restart');
      await seller.restart();

      seller.registration.fund();
      const registered = await step(
        'gyblos seller register',
        {},
        { answers: ['yes'] },
      );
      assert.ok(
        registered.includes(
          'Sign and submit this registration on Solana mainnet, paying real SOL? (yes/no):',
        ),
        registered,
      );
      assert.ok(
        registered.includes('Registered: this seller may now publish.'),
        registered,
      );
      await seller.edit('publish = false', guide.setting('publish = '));
      guide.words('gyblos seller service restart');
      await seller.restart();
      guide.elsewhere('gyblos seller status --online');
      await firstDayListed(seller);
      const name = await seller.run(['seller', 'name', 'First day']);
      assert.equal(name.code, 0, name.stderr);

      guide.elsewhere('gyblos buyer init --advanced', 'gyblos buyer login');
      const buyer = await firstDayBuyer(seller, MODEL);
      const prepared = await buyer.run(
        guide.words('gyblos tokenizer --model qwen3.6-35b-a3b'),
      );
      assert.equal(prepared.code, 0, prepared.stderr);
      const chat = guide.words('gyblos buyer chat --seller NODE_ID', {
        NODE_ID: role.nodeId,
      });
      const before = await firstDayFreeAnswer(buyer, chat);
      const counted = await step('gyblos seller status');
      assert.match(counted, /last 24h\s+1 completed, 0 failed/, counted);

      await step(
        'gyblos seller rpc set',
        {},
        {
          answers: [seller.host.chain.url],
        },
      );
      await seller.host.chain.fund(role.facilitator, 50_000_000n, 0n);
      await seller.edit(/^free = .*$/m, guide.setting('price = '));
      assert.match(
        (await step('gyblos doctor --online')).trimEnd(),
        /Result: READY.*$/,
      );
      guide.words('gyblos seller service restart');
      await seller.restart();
      for (const limit of [
        ['max', '0.5'],
        ['auto', '0.2', '0.5'],
      ]) {
        const set = await buyer.run(['buyer', ...limit]);
        assert.equal(set.code, 0, set.stderr);
      }
      const paid = await buyer.run(
        ['buyer', 'chat', '--auto-price-ceilings'],
        chatQuestions('first paid question'),
      );
      assert.equal(paid.code, 0, paid.stderr);
      assert.equal(chatAnswerCount(paid.stdout), 1, paid.stdout + paid.stderr);
      assert.equal(chatApprovals(paid.stdout).length, 1, paid.stdout);
      assert.equal(await buyer.balance(), before - 1_000_000n);
      guide.words('gyblos seller service stop');
      const stopped = await seller.stop();
      assert.equal(stopped.code, 0, stopped.stdout + stopped.stderr);
      const off = await seller.run(['seller', 'status']);
      assert.match(off.stdout, /Result: STOPPED/, off.stdout + off.stderr);
      guide.words('gyblos seller service start');
      assert.match(await seller.start(), /Result: RUNNING/);
      await step('gyblos seller service uninstall');
      assert.match(
        (await seller.run(['seller', 'status'])).stdout,
        /Result: NOT_CONFIRMED/,
      );
      guide.finished();
      assert.deepEqual(seller.host.chain.errors(), []);
    } finally {
      await seller.close();
      await tokenizer.close();
      await engine.close();
    }
  },
);
