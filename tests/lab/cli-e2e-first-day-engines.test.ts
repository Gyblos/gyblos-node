import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { FILE_MODES } from '@gyblos/config';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  cliE2eFirstDay,
  type CliE2eFirstDay,
} from '../support/cli-e2e-first-day';
import {
  firstDayBuyer,
  firstDayFreeAnswer,
  firstDayListed,
} from '../support/cli-e2e-first-day-steps';
import {
  contractMessages,
  FAKE_ANTHROPIC_MODEL,
  startFakeAnthropic,
} from '../support/fake-anthropic';
import {
  contractCompletion,
  listing,
  startFakeOpenAi,
} from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const KEY = { name: 'PROVIDER_API_KEY', value: 'synthetic-provider-key' };
const SETUP =
  'setup --role seller --mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

async function sellsForFree(
  seller: CliE2eFirstDay,
  init: readonly string[],
  use: { model: string; key: boolean },
) {
  const ok = async (
    args: readonly string[],
    options?: Parameters<typeof seller.run>[1],
  ) => {
    const done = await seller.run(args, options);
    const shown = done.stdout + done.stderr;
    assert.equal(done.code, 0, `${args.join(' ')}\n${shown}`);
    assert.ok(!shown.includes(KEY.value), shown);
    return done.stdout;
  };
  await ok(['seller', 'init', ...init, '--publish']);
  await ok(SETUP.split(' '), {
    env: { GYBLOS_RPC_URL: seller.registration.url },
  });
  const role = await seller.role();
  seller.registration.confirms(role, { GYBLOS_HOME: seller.home });
  if (use.key) {
    const missing = await seller.run(['doctor']);
    assert.equal(missing.code, 1, missing.stdout);
    assert.match(missing.stdout, /SELLER_OFFER_API_KEY_MISSING/);
    assert.match(missing.stdout, /Result: NOT READY/);
    await writeFile(
      join(seller.home, 'seller.env'),
      `${KEY.name}=${KEY.value}\n`,
      { mode: FILE_MODES.privateFile },
    );
  }
  const loaded = use.key ? { env: { [KEY.name]: KEY.value } } : {};
  assert.match((await ok(['doctor'], loaded)).trimEnd(), /Result: READY.*$/);
  seller.registration.fund();
  assert.match(
    await ok(['seller', 'register'], { answers: ['yes'] }),
    /Registered: this seller may now publish\./,
  );
  await seller.install();
  await firstDayListed(seller);
  const buyer = await firstDayBuyer(seller, use.model);
  await firstDayFreeAnswer(buyer, ['buyer', 'chat', '--seller', role.nodeId]);
  assert.match(
    await ok(['seller', 'status']),
    /last 24h\s+1 completed, 0 failed/,
  );
  assert.deepEqual(seller.host.chain.errors(), []);
}

void test(
  'a new person sells from a provider that speaks the OpenAI API with the key only in seller.env',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.hostMs },
  async () => {
    const engine = await startFakeOpenAi(contractCompletion('ok'), listing());
    const seller = await cliE2eFirstDay();
    try {
      await sellsForFree(
        seller,
        `--engine openai --url ${engine.base} --model acme-chat-small --upstream-model acme/chat-small --context-tokens 32768 --api-key-env ${KEY.name}`.split(
          ' ',
        ),
        { model: 'acme-chat-small', key: true },
      );
      const asked = engine.seen.filter((call) => call.method === 'POST');
      assert.ok(
        asked.some((call) => call.body.includes('first free question')),
      );
      for (const call of asked)
        assert.equal(call.authorization, `Bearer ${KEY.value}`);
    } finally {
      await seller.close();
      await engine.close();
    }
  },
);

void test(
  'a new person sells from a provider that speaks the Anthropic API with the key only in seller.env',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.hostMs },
  async () => {
    const engine = await startFakeAnthropic(contractMessages('ok'));
    const seller = await cliE2eFirstDay();
    try {
      await sellsForFree(
        seller,
        `--engine anthropic --url ${engine.base} --model ${FAKE_ANTHROPIC_MODEL} --context-tokens 32768 --api-key-env ${KEY.name}`.split(
          ' ',
        ),
        { model: FAKE_ANTHROPIC_MODEL, key: true },
      );
      const asked = engine.seen.filter((call) => call.method === 'POST');
      assert.ok(
        asked.some((call) =>
          JSON.stringify(call.body).includes('first free question'),
        ),
      );
      for (const call of asked)
        assert.equal(call.headers['x-api-key'], KEY.value);
    } finally {
      await seller.close();
      await engine.close();
    }
  },
);

void test(
  "a new person sells any model of a local Ollama through Ollama's OpenAI address",
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.hostMs },
  async () => {
    const model = 'gemma3:4b';
    const engine = await startFakeOpenAi(
      contractCompletion('ok'),
      listing([model]),
    );
    const seller = await cliE2eFirstDay();
    try {
      await sellsForFree(
        seller,
        `--engine openai --url ${engine.base} --model ${model} --context-tokens 4096 --api-key-env none`.split(
          ' ',
        ),
        { model, key: false },
      );
      for (const call of engine.seen)
        assert.equal(call.authorization, undefined);
    } finally {
      await seller.close();
      await engine.close();
    }
  },
);
