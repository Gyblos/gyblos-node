import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { FREE_BUYER_CODES, PAID_BUYER } from '@gyblos/buyer/constants';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { ROUTES } from '@gyblos/config';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eAskFree } from '../support/cli-e2e-free';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eStart } from '../support/cli-e2e-process';
import { CLI_E2E_MODEL } from '../support/cli-e2e-setup';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const QUESTION = 'synthetic question for one command';
const SAVED = [0, 'Most channels open at once saved.\n', ''];
const HEADER =
  'nodeId    owner     state  source  pinned  model  in USDC/Mtok  out USDC/Mtok  price';
const OTHER_MODEL = 'nobody/serves-this';

void test(
  'buyer free answers from a free seller and never pays a paid one',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.PAID);
      const free = await host.seller(CLI_E2E_OFFERS.FREE);
      const paidBefore = paid.generations();
      const sent = host.chain.sent().length;
      for (const [sellers, answered] of [
        [[paid], false],
        [[paid, free], true],
      ] as const) {
        const buyer = await host.buyer([...sellers]);
        const balance = await buyer.balance();
        const running = cliE2eStart(['buyer', 'free'], {
          cwd: buyer.home.root,
          env: buyer.env,
        });
        assert.deepEqual(
          await cliE2eAskFree(buyer, running, QUESTION),
          answered
            ? [200, CONTRACT_TEXT.join(''), undefined, undefined]
            : [503, undefined, true, SELLER_SELECTION_CODES.NO_CANDIDATES],
        );
        assert.deepEqual(await buyer.pool(), []);
        assert.equal(await buyer.balance(), balance);
      }
      assert.equal(free.generations(), 1);
      assert.equal(paid.generations(), paidBefore);
      assert.equal(host.chain.sent().length, sent);
      const paying = await host.buyer([paid]);
      await paying.start();
      assert.equal((await paying.ask(QUESTION)).execution, 'paid');
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer auto refuses a dearer seller before sending, and pays at exactly the listed price',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.MID);
      const buyer = await host.buyer([seller], cliE2eAnySeller(host));
      await cliE2eListed(host, seller);
      const outcome = async (words: readonly string[]) => {
        const saved = await buyer.run(['buyer', 'auto', ...words]);
        assert.deepEqual(
          [saved.code, saved.stdout, saved.stderr],
          [0, 'Auto settings saved. Restart the buyer to apply them.\n', ''],
        );
        const before = seller.generations();
        await buyer.start(['--auto-price-ceilings']);
        const reply = await buyer.ask(QUESTION);
        assert.equal((await buyer.current().stop()).code, 0);
        return [
          reply.execution,
          reply.neverSent,
          seller.generations() - before,
          (await buyer.pool()).length,
          reply.payment?.approvedAtomic,
        ];
      };
      assert.deepEqual(await outcome(['4.15', '8.32']), [
        undefined,
        true,
        0,
        0,
        undefined,
      ]);
      assert.deepEqual(await outcome(['4.16', '8.32']), [
        'paid',
        undefined,
        1,
        1,
        '30',
      ]);
      const json = await buyer.run(['buyer', 'auto', '0.5', '1.25', '--json']);
      assert.deepEqual([json.code, json.stderr], [0, '']);
      const { request } = parseBuyerSelectionConfig(
        parseBuyerConfigToml(await readFile(buyer.configPath, 'utf8')),
      );
      assert.deepEqual(request.priceCeilings, {
        inputAtomicPerMtok: '500000',
        outputAtomicPerMtok: '1250000',
      });
      assert.deepEqual(JSON.parse(json.stdout), {
        ok: true,
        version: 1,
        data: {
          command: 'auto',
          prices: {
            inputAtomicPerMtok: '500000',
            outputAtomicPerMtok: '1250000',
          },
          removed: [],
        },
      });
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer max-channels keeps one channel open at most until the limit is raised',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const sellers = [await host.seller(), await host.seller()] as const;
      const buyer = await host.buyer([...sellers]);
      const ask = async (seller: (typeof sellers)[number]) => {
        const before = seller.generations();
        await buyer.start(['--seller', seller.role.nodeId]);
        const reply = await buyer.ask(QUESTION);
        assert.equal((await buyer.current().stop()).code, 0);
        return [
          reply.execution,
          reply.neverSent,
          seller.generations() - before,
          (await buyer.pool()).length,
        ];
      };
      const one = await buyer.run(['buyer', 'max-channels', '1']);
      assert.deepEqual([one.code, one.stdout, one.stderr], SAVED);
      assert.deepEqual(await ask(sellers[0]), ['paid', undefined, 1, 1]);
      const balance = await buyer.balance();
      assert.deepEqual(await ask(sellers[1]), [undefined, true, 0, 1]);
      assert.equal(await buyer.balance(), balance);
      const two = await buyer.run(['buyer', 'max-channels', '2']);
      assert.deepEqual([two.code, two.stdout, two.stderr], SAVED);
      assert.deepEqual(await ask(sellers[1]), ['paid', undefined, 1, 2]);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer sellers lists the registered sellers with their prices, filters by model and says when the index is down',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.MID);
      const free = await host.seller(CLI_E2E_OFFERS.FREE);
      const buyer = await host.buyer([paid], cliE2eAnySeller(host));
      await cliE2eListed(host, paid);
      await cliE2eListed(host, free);
      const row = (seller: typeof paid, prices: string) =>
        `${seller.role.nodeId.slice(0, 8)}  ${seller.role.owner.slice(0, 8)}  alive  index  -  ${CLI_E2E_MODEL}  ${prices}`;
      const text = await buyer.run(['buyer', 'sellers']);
      const [header, ...rows] = text.stdout.trimEnd().split('\n');
      assert.deepEqual([text.code, header, text.stderr], [0, HEADER, '']);
      const table = [row(paid, '4.16  8.32  paid'), row(free, '0  0  free')];
      assert.deepEqual(rows.slice(0, 2).sort(), table.sort());
      assert.deepEqual(rows.slice(2), [
        `These are the sellers of ${CLI_E2E_MODEL}, the model in your settings. To see another model, run \`gyblos buyer sellers --model <id>\`. Models served now: ${CLI_E2E_MODEL}.`,
      ]);
      const chosen = await buyer.run([
        'buyer',
        'sellers',
        '--model',
        CLI_E2E_MODEL,
      ]);
      assert.deepEqual(
        chosen.stdout.trimEnd().split('\n').slice(1).sort(),
        table,
      );

      const json = await buyer.run(['buyer', 'sellers', '--json']);
      const listed = JSON.parse(json.stdout) as {
        ok: boolean;
        data: {
          sellers: { nodeId: string; models: unknown }[];
          degraded: boolean;
        };
      };
      assert.deepEqual(
        [json.code, listed.ok, listed.data.degraded, json.stderr],
        [0, true, false, ''],
      );
      assert.deepEqual(
        listed.data.sellers.map((seller) => seller.nodeId).sort(),
        [paid.role.nodeId, free.role.nodeId].sort(),
      );
      assert.deepEqual(
        listed.data.sellers.find((seller) => seller.nodeId === paid.role.nodeId)
          ?.models,
        [
          {
            modelId: CLI_E2E_MODEL,
            inputAtomic: '4160000',
            outputAtomic: '8320000',
            free: false,
          },
        ],
      );

      const nobody = await buyer.run([
        'buyer',
        'sellers',
        '--model',
        OTHER_MODEL,
      ]);
      assert.deepEqual(
        [nobody.code, nobody.stdout.trimEnd(), nobody.stderr],
        [
          0,
          `No seller serves ${OTHER_MODEL} right now. Models served now: ${CLI_E2E_MODEL}.`,
          '',
        ],
      );
      const empty = await buyer.run([
        'buyer',
        'sellers',
        '--model',
        OTHER_MODEL,
        '--json',
      ]);
      assert.deepEqual(JSON.parse(empty.stdout), {
        ok: true,
        version: 1,
        data: { model: OTHER_MODEL, sellers: [], degraded: false },
      });

      host.index.available(false);
      const down = await buyer.run(['buyer', 'sellers']);
      assert.deepEqual(
        [down.code, down.stdout.trimEnd(), down.stderr.trim()],
        [
          0,
          HEADER,
          'the discovery index could not be read; showing configured sellers only',
        ],
      );
    } finally {
      await host.close();
    }
  },
);

void test(
  'logs --role buyer prints one record per refused request, without the question or the token',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const buyer = await host.buyer([await host.seller(CLI_E2E_OFFERS.FREE)]);
      const empty = await buyer.run(['logs', '--role', P2P_ROLES.BUYER]);
      assert.deepEqual([empty.code, empty.stdout, empty.stderr], [0, '', '']);

      await buyer.start();
      const token = await buyer.token();
      for (const model of ['nobody/first', 'nobody/second']) {
        const refused = await fetch(buyer.url + ROUTES.inference, {
          method: 'POST',
          headers: {
            authorization: `${PAID_BUYER.authScheme} ${token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: QUESTION }],
          }),
        });
        assert.equal(refused.ok, false);
        await refused.body?.cancel();
      }
      assert.equal((await buyer.current().stop()).code, 0);
      const json = await buyer.run(['logs', '--role', 'buyer', '--json']);
      const records = json.stdout.trimEnd().split('\n');
      assert.deepEqual([json.code, json.stderr], [0, '']);
      assert.equal(records.length, 2, json.stdout);
      for (const record of records) {
        const { ok, data } = JSON.parse(record) as {
          ok: boolean;
          data: Record<string, unknown>;
        };
        assert.deepEqual(
          [ok, data.component, data.operation, data.code],
          [true, 'buyer-http', 'chat', FREE_BUYER_CODES.INVALID],
        );
      }
      const text = await buyer.run(['logs', '--role', 'buyer']);
      const lines = text.stdout.trimEnd().split('\n');
      assert.equal(lines.length, records.length);
      for (const line of lines)
        assert.match(
          line,
          /^\S+Z error buyer-http\/chat input FREE_BUYER_INVALID_REQUEST failure /,
        );
      const last = await buyer.run([
        'logs',
        '--role',
        'buyer',
        '--json',
        '--limit',
        '1',
      ]);
      assert.equal(last.stdout.trimEnd(), records.at(-1));
      for (const secret of [QUESTION, token])
        assert.equal((json.stdout + text.stdout).includes(secret), false);
    } finally {
      await host.close();
    }
  },
);
