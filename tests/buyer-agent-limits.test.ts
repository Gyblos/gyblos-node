import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { HTTP_STATUS, LOCALHOST, rolePathIn } from '@gyblos/config';
import {
  contextNotices,
  runningBuyerLimits,
} from '@gyblos/node-app/buyer-agent-limits';
import {
  AGENT_TOOLS,
  claudeCodeEnvironment,
  type AgentModel,
} from '@gyblos/node/agent-setup';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { writePrivateFile } from '@gyblos/runtime/private-file';

const ORIGIN = `http://${LOCALHOST}:4031`;
const UNKNOWN: AgentModel = { id: 'mine', maxOutputTokens: 4096 };
const LARGE = { id: 'large', maxOutputTokens: 4096, contextTokens: 32_768 };

async function limitsFrom(t: TestContext, listener: RequestListener) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-agent-limits-'));
  const environment = { GYBLOS_HOME: home };
  const file = rolePathIn(environment, P2P_ROLES.BUYER, PAID_BUYER.tokenFile);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writePrivateFile(file, 'synthetic-token\n', PAID_BUYER.tokenFileBytes);
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(home, { recursive: true, force: true });
  });
  const { port } = server.address() as AddressInfo;
  return runningBuyerLimits(`http://${LOCALHOST}:${port}`, environment);
}

const row = (
  id: string,
  context_length: number,
  max_output_tokens: number,
) => ({
  id,
  context_length,
  max_output_tokens,
});

void test('the running buyer gives each model its size, and rows no tool can use are ignored', async (t) => {
  const limits = await limitsFrom(t, (_request, response) =>
    response.end(
      JSON.stringify({
        data: [
          row('good', 32_768, 4096),
          row('zero', 32_768, 0),
          row('negative', 32_768, -1),
          { id: 'unknown', max_output_tokens: 4096 },
        ],
      }),
    ),
  );
  assert.deepEqual(
    [...limits],
    [['good', { contextTokens: 32_768, maxOutputTokens: 4096 }]],
  );
});

void test('a refused read is not a model list', async (t) => {
  const limits = await limitsFrom(t, (_request, response) =>
    response
      .writeHead(HTTP_STATUS.unauthorized)
      .end(JSON.stringify({ data: [row('good', 32_768, 4096)] })),
  );
  assert.equal(limits.size, 0);
});

void test('an answer that never ends is cut off at a fixed size', async (t) => {
  let sent = 0;
  const chunk = Buffer.alloc(65_536, 32);
  const limits = await limitsFrom(t, (_request, response) => {
    const push = () => {
      while (!response.destroyed) {
        sent += chunk.length;
        if (sent > 64 * 1024 * 1024) return void response.end();
        if (!response.write(chunk)) return void response.once('drain', push);
      }
    };
    push();
  });
  assert.equal(limits.size, 0);
  assert.ok(sent < 32 * 1024 * 1024, String(sent));
});

void test('Claude Code names the models it leaves out, and which sizes are not known', () => {
  const endpoint = { origin: ORIGIN, models: [UNKNOWN, LARGE] };
  assert.match(
    claudeCodeEnvironment(endpoint),
    /^export ANTHROPIC_MODEL=large$/m,
  );
  assert.deepEqual(contextNotices(AGENT_TOOLS.CLAUDE_CODE, endpoint), [
    'The context size of mine is not known, so this uses 8192 tokens. Run this command again while the buyer is running (`gyblos buyer start`), or pass --context <tokens>.',
    'Claude Code needs a model with at least 16384 tokens of context, so these settings leave out mine.',
  ]);
  assert.deepEqual(contextNotices(AGENT_TOOLS.PI, endpoint).length, 1);
  assert.deepEqual(
    contextNotices(AGENT_TOOLS.CLAUDE_CODE, { ...endpoint, models: [LARGE] }),
    [],
  );
});

void test('Claude Code keeps half of its context for the question', () => {
  const output = (models: AgentModel[]) =>
    /MAX_OUTPUT_TOKENS=(\d+)/.exec(
      claudeCodeEnvironment({ origin: ORIGIN, models }),
    )?.[1];
  const wide = { id: 'wide', maxOutputTokens: 16_384, contextTokens: 32_768 };
  const narrow = { id: 'narrow', maxOutputTokens: 4096, contextTokens: 16_384 };
  assert.equal(output([wide, narrow]), '8192');
  assert.equal(output([{ ...wide, contextTokens: 20_000 }]), '10000');
  assert.equal(output([wide]), '16384');
});
