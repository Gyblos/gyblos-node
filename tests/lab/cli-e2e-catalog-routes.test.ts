import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BUYER_DISCOVERY, PAID_BUYER } from '@gyblos/buyer/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2ePorts } from '../support/cli-e2e-port';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const CONFIGURED_ONLY_MODEL = 'configured-only';

async function closedIndexUrl() {
  const ports = cliE2ePorts();
  const port = await ports.reserve();
  await ports.release();
  return `http://127.0.0.1:${port}`;
}

void test(
  'a buyer with catalog routes lists the free models its index serves and answers any other name with 404',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.FREE);
      const buyer = await host.buyer([seller], (config) => {
        config.catalogModels = true;
        config.request.maxAtomic = '0';
        config.request.selection = {
          ...config.request.selection,
          modelId: CONFIGURED_ONLY_MODEL,
        };
      });
      await buyer.start();
      const auth = `${PAID_BUYER.authScheme} ${await buyer.token()}`;

      const listed = await fetch(`${buyer.url}/v1/models`, {
        headers: { authorization: auth },
        signal: AbortSignal.timeout(CLI_E2E.stepMs),
      });
      assert.equal(listed.status, 200);
      const { data } = (await listed.json()) as { data: { id: string }[] };
      assert.deepEqual(
        data.map((model) => model.id),
        [CLI_E2E_MODEL],
      );

      const unknown = await fetch(`${buyer.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(CLI_E2E.stepMs),
        body: JSON.stringify({
          model: 'not-in-the-catalog',
          messages: [{ role: 'user', content: 'synthetic question' }],
          max_tokens: 16,
          stream: false,
        }),
      });
      assert.equal(unknown.status, 404);
      const refusal = (await unknown.json()) as { error: { code: string } };
      assert.equal(refusal.error.code, 'FREE_BUYER_MODEL_NOT_FOUND');

      const unnamed = await fetch(`${buyer.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(CLI_E2E.stepMs),
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'synthetic question' }],
          max_tokens: 16,
          stream: false,
        }),
      });
      assert.equal(unnamed.status, 404);

      const before = seller.generations();
      const served = await fetch(`${buyer.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(CLI_E2E.stepMs),
        body: JSON.stringify({
          model: CLI_E2E_MODEL,
          messages: [{ role: 'user', content: 'synthetic question' }],
          max_tokens: 16,
          stream: false,
        }),
      });
      assert.equal(served.status, 200);
      assert.equal(seller.generations(), before + 1);
      assert.equal((await buyer.current().stop()).code, 0);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer agent setup lists the catalog models, not the configured selection, when catalog routes are on',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.FREE);
      const buyer = await host.buyer([seller], (config) => {
        config.catalogModels = true;
        config.request.maxAtomic = '0';
        config.request.selection = {
          ...config.request.selection,
          modelId: CONFIGURED_ONLY_MODEL,
        };
      });
      const printed = await buyer.run(['buyer', 'agent', 'codex', '--json']);
      assert.equal(printed.code, 0, printed.stderr);
      const answer = JSON.parse(printed.stdout) as {
        data: { models: { id: string }[] };
      };
      assert.deepEqual(
        answer.data.models.map((model) => model.id),
        [CLI_E2E_MODEL],
      );
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer agent setup stops with an error when the catalog cannot be read',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.FREE);
      const indexUrl = await closedIndexUrl();
      const buyer = await host.buyer([seller], (config) => {
        config.catalogModels = true;
        config.request.maxAtomic = '0';
        config.discovery = {
          baseUrl: indexUrl,
          maxPages: BUYER_DISCOVERY.maxPages,
        };
      });
      const printed = await buyer.run(['buyer', 'agent', 'codex', '--json']);
      assert.notEqual(printed.code, 0);
      assert.match(printed.stdout + printed.stderr, /ENDPOINT/);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer agent setup lists a paid-only model under Paid Auto, on its declared usage',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.PAID);
      const buyer = await host.buyer([paid], (config) => {
        config.catalogModels = true;
        delete config.pinnedNodeId;
        config.sellers = [];
        config.discovery = {
          baseUrl: host.index.baseUrl,
          maxPages: BUYER_DISCOVERY.maxPages,
          open: true,
          paidAuto: true,
        };
      });
      const printed = await buyer.run(['buyer', 'agent', 'codex', '--json']);
      assert.equal(printed.code, 0, printed.stdout + printed.stderr);
      const answer = JSON.parse(printed.stdout) as {
        data: { models: { id: string }[] };
      };
      assert.deepEqual(
        answer.data.models.map((model) => model.id),
        [CLI_E2E_MODEL],
      );
    } finally {
      await host.close();
    }
  },
);

const CONFIGURED_SUBSET_MODEL = 'configured-subset';
const CONFIGURED_SUBSET_TOKENS = 64;

void test(
  'a paid buyer whose config lists a model subset still lists every catalog model on /v1/models and in buyer agent',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.PAID);
      const buyer = await host.buyer([paid], (config) => {
        delete config.pinnedNodeId;
        config.sellers = [];
        config.discovery = {
          baseUrl: host.index.baseUrl,
          maxPages: BUYER_DISCOVERY.maxPages,
          open: true,
          paidAuto: true,
        };
        config.request.selection = {
          modelId: CONFIGURED_SUBSET_MODEL,
          variant: null,
          quantization: null,
        };
        config.models = [
          {
            id: CONFIGURED_SUBSET_MODEL,
            aliases: [],
            selection: config.request.selection,
            maxTokens: CONFIGURED_SUBSET_TOKENS,
          },
        ];
      });
      const every = [CLI_E2E_MODEL, CONFIGURED_SUBSET_MODEL].sort();
      const printed = await buyer.run(['buyer', 'agent', 'codex', '--json']);
      assert.equal(printed.code, 0, printed.stdout + printed.stderr);
      const answer = JSON.parse(printed.stdout) as {
        data: { models: { id: string }[] };
      };
      assert.deepEqual(
        answer.data.models.map((model) => model.id).sort(),
        every,
      );

      await buyer.start();
      const listed = await fetch(`${buyer.url}/v1/models`, {
        headers: {
          authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
        },
        signal: AbortSignal.timeout(CLI_E2E.stepMs),
      });
      assert.equal(listed.status, 200);
      const { data } = (await listed.json()) as {
        data: { id: string; max_output_tokens: number }[];
      };
      assert.deepEqual(data.map((model) => model.id).sort(), every);
      assert.equal(
        data.find((model) => model.id === CONFIGURED_SUBSET_MODEL)
          ?.max_output_tokens,
        CONFIGURED_SUBSET_TOKENS,
      );

      const unnamed = await fetch(`${buyer.url}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
          'content-type': 'application/json',
        },
        signal: AbortSignal.timeout(CLI_E2E.stepMs),
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'synthetic question' }],
          max_tokens: 16,
          stream: false,
        }),
      });
      assert.equal(unnamed.status, 404);
      assert.equal((await buyer.current().stop()).code, 0);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a buyer that pins its seller keeps exactly its configured model list in buyer agent',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.PAID);
      const buyer = await host.buyer([paid], (config) => {
        config.request.selection = {
          modelId: CONFIGURED_SUBSET_MODEL,
          variant: null,
          quantization: null,
        };
        config.models = [
          {
            id: CONFIGURED_SUBSET_MODEL,
            aliases: [],
            selection: config.request.selection,
            maxTokens: CONFIGURED_SUBSET_TOKENS,
          },
        ];
      });
      const printed = await buyer.run(['buyer', 'agent', 'codex', '--json']);
      assert.equal(printed.code, 0, printed.stdout + printed.stderr);
      const answer = JSON.parse(printed.stdout) as {
        data: { models: { id: string }[] };
      };
      assert.deepEqual(
        answer.data.models.map((model) => model.id),
        [CONFIGURED_SUBSET_MODEL],
      );
    } finally {
      await host.close();
    }
  },
);
