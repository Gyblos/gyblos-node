import assert from 'node:assert/strict';
import { request as call, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { answerBuyerChallenge } from '@gyblos/buyer/buyer-proof';
import { PAID_BUYER } from '@gyblos/buyer/constants';
import { LOCALHOST, ROUTES } from '@gyblos/config';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eRun } from '../support/cli-e2e-process';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const options = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.hostMs,
};
interface Key {
  id: string;
  name: string;
  revoked: boolean;
  spentAtomic: string;
}
interface Reply {
  ok: boolean;
  message?: string;
  data?: { id: string; secret: string; snapshot: { keys: Key[] } };
}

async function prepared() {
  const host = await cliE2eHost();
  const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
  const buyer = await host.buyer([seller]);
  await buyer.start();
  const run = async (args: string[], env = buyer.env) => {
    const { code, stdout } = await cliE2eRun(
      ['buyer', 'keys', ...args, '--json'],
      { cwd: buyer.home.root, env },
    );
    return { code, reply: JSON.parse(stdout) as Reply };
  };
  const keys = async () => (await run(['list'])).reply.data!.snapshot.keys;
  const ask = (secret: string) =>
    fetch(buyer.url + ROUTES.inference, {
      method: 'POST',
      headers: {
        authorization: `${PAID_BUYER.authScheme} ${secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: CLI_E2E_MODEL,
        messages: [{ role: 'user', content: 'synthetic question' }],
        max_tokens: 16,
      }),
    });
  return { host, buyer, run, keys, ask };
}

void test(
  'a key made by the command pays up to its limit, shows what it spent and is refused after revoke',
  options,
  async () => {
    const { host, buyer, run, keys, ask } = await prepared();
    try {
      const made = (await run(['create', 'spender', '--limit', '0.00005']))
        .reply.data!;
      let answers = 0;
      let refused: Response | undefined;
      while (!refused && answers < 10) {
        const response = await ask(made.secret);
        if (response.status === 200) answers++;
        else refused = response;
        await response.arrayBuffer();
      }
      assert.ok(refused, 'the limit never stopped the key');
      assert.ok(answers > 0);
      const [spent] = await keys();
      assert.equal(spent?.spentAtomic, String(answers * 8));
      assert.ok(BigInt(spent.spentAtomic) <= 50n);
      const shown = await buyer.run(['buyer', 'keys', 'list']);
      assert.match(shown.stdout, /Limit: 0\.00005 USDC Spent: 0\.0000\d+ USDC/);
      assert.equal((await run(['revoke', made.id])).code, 0);
      assert.equal((await ask(made.secret)).status, 401);
    } finally {
      await host.close();
    }
  },
);

void test(
  'lost, slow and cut replies say the change is not confirmed although the buyer made it',
  options,
  async () => {
    const { host, buyer, run, keys } = await prepared();
    let mode: 'lost' | 'slow' | 'cut' = 'lost';
    const real = Number(new URL(buyer.url).port);
    const token = await buyer.token();
    const proxy = createServer((incoming, outgoing) => {
      if (answerBuyerChallenge(token, incoming, outgoing)) return;
      const forward = call(
        {
          host: LOCALHOST,
          port: real,
          path: incoming.url,
          method: incoming.method,
          headers: { ...incoming.headers, host: `${LOCALHOST}:${real}` },
        },
        (answer) => {
          let body = '';
          answer.on('data', (part: Buffer) => (body += part.toString('utf8')));
          answer.on('end', () => {
            const send = (text: string) => {
              outgoing.writeHead(answer.statusCode!, {
                'content-type': 'application/json',
              });
              outgoing.end(text);
            };
            if (incoming.method !== 'POST') send(body);
            else if (mode === 'lost') outgoing.destroy();
            else if (mode === 'cut') send(body.slice(0, 40));
            else setTimeout(() => send(body), 11_000);
          });
        },
      );
      forward.on('error', () => outgoing.destroy());
      incoming.pipe(forward);
    });
    await new Promise<void>((resolve) => proxy.listen(0, LOCALHOST, resolve));
    const env = {
      ...buyer.env,
      [CLI_E2E_ENV.buyerPort]: String((proxy.address() as AddressInfo).port),
    };
    try {
      for (const next of ['lost', 'slow', 'cut'] as const) {
        mode = next;
        const created = await run(['create', next, '--limit', '5'], env);
        assert.equal(created.code, 1, next);
        assert.equal(created.reply.ok, false, next);
        assert.equal(
          created.reply.message,
          "Couldn't confirm that the key was created. Run `gyblos buyer keys list`: if it's there, revoke it and create another.",
        );
        const key = (await keys()).find(({ name }) => name === next);
        assert.equal(key?.revoked, false, next);
        const revoked = await run(['revoke', key.id], env);
        assert.equal(revoked.code, 1, next);
        assert.equal(
          revoked.reply.message,
          "Couldn't confirm that the key was revoked. Run `gyblos buyer keys list` to check.",
        );
        assert.equal(
          (await keys()).find(({ id }) => id === key.id)?.revoked,
          true,
        );
      }
    } finally {
      proxy.closeAllConnections();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
      await host.close();
    }
  },
);
