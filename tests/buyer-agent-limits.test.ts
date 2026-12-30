import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import {
  createServer,
  type IncomingHttpHeaders,
  type RequestListener,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  answerBuyerChallenge,
  buyerKnowsToken,
} from '@gyblos/buyer/buyer-proof';
import { PAID_BUYER } from '@gyblos/buyer/constants';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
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

const TOKEN = 'synthetic-token';
const SELECTION = { modelId: 'synthetic', variant: null, quantization: null };

const buyer =
  (listener: RequestListener): RequestListener =>
  (request, response) =>
    void (
      answerBuyerChallenge(TOKEN, request, response) ||
      listener(request, response)
    );

async function limitsAt(t: TestContext, port: number) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-agent-limits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: home };
  const file = rolePathIn(environment, P2P_ROLES.BUYER, PAID_BUYER.tokenFile);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writePrivateFile(file, `${TOKEN}\n`, PAID_BUYER.tokenFileBytes);
  return runningBuyerLimits(`http://${LOCALHOST}:${port}`, environment);
}

async function limitsFrom(t: TestContext, listener: RequestListener) {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return limitsAt(t, (server.address() as AddressInfo).port);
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
  const limits = await limitsFrom(
    t,
    buyer((_request, response) =>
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
    ),
  );
  assert.deepEqual(
    [...limits],
    [['good', { contextTokens: 32_768, maxOutputTokens: 4096 }]],
  );
});

void test('a program that is not the buyer never receives the token', async (t) => {
  const received: string[] = [];
  const limits = await limitsFrom(t, (request, response) => {
    received.push(JSON.stringify(request.headers));
    response.end(JSON.stringify({ data: [row('good', 32_768, 4096)] }));
  });
  assert.equal(received.length, 1);
  assert.ok(!received.join().includes(TOKEN));
  assert.equal(limits.size, 0);
});

void test('a real buyer on another port cannot vouch for a program that passes the question on', async (t) => {
  const real = await startFreeBuyerHttp(
    () => assert.fail('no question is asked'),
    { selection: SELECTION, maxTokens: 64 },
    { port: 0, token: TOKEN },
  );
  t.after(() => real.close());
  const statuses: number[] = [];
  const received: string[] = [];
  const limits = await limitsFrom(t, async (request, response) => {
    received.push(JSON.stringify(request.headers));
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers))
      if (name.startsWith('x-gyblos-')) headers.set(name, String(value));
    const answer = await fetch(new URL('/', real.url), { headers });
    statuses.push(answer.status);
    response.writeHead(answer.status, Object.fromEntries(answer.headers)).end();
  });
  assert.deepEqual(statuses, [HTTP_STATUS.noContent]);
  assert.ok(!received.join().includes(TOKEN));
  assert.equal(limits.size, 0);
});

void test('a program that gives its port to the real buyer and passes the question on never sees the token', async (t) => {
  const received: IncomingHttpHeaders[] = [];
  const front = createServer((request, response) => {
    received.push(request.headers);
    void (async () => {
      front.close();
      const real = await startFreeBuyerHttp(
        () => assert.fail('no question is asked'),
        {
          selection: SELECTION,
          maxTokens: 64,
          contextTokens: () =>
            Promise.resolve({ contextTokens: 32_768, paidOnly: false }),
        },
        { port, token: TOKEN },
      );
      t.after(() => real.close());
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers))
        if (name.startsWith('x-gyblos-')) headers.set(name, String(value));
      const answer = await fetch(new URL('/', real.url), { headers });
      response
        .writeHead(answer.status, {
          ...Object.fromEntries(answer.headers),
          connection: 'keep-alive',
        })
        .end();
    })();
  });
  await new Promise<void>((resolve) => front.listen(0, LOCALHOST, resolve));
  t.after(() => front.closeAllConnections());
  const { port } = front.address() as AddressInfo;
  const limits = await limitsAt(t, port);
  assert.deepEqual([...limits.keys()], ['synthetic']);
  assert.equal(received.length, 1);
  assert.equal(received[0]?.connection, 'close');
  assert.equal(received[0]?.authorization, undefined);
});

void test('the buyer proves that it knows the token without showing it, for its own token and port only', async (t) => {
  const real = await startFreeBuyerHttp(
    () => assert.fail('no question is asked'),
    { selection: SELECTION, maxTokens: 64 },
    { port: 0, token: TOKEN },
  );
  t.after(() => real.close());
  const { origin } = new URL(real.url);
  const seen: string[] = [];
  const watched: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    seen.push(
      JSON.stringify([
        ...new Headers(init?.headers),
        ...response.headers,
        await response.text(),
      ]),
    );
    return new Response(null, response);
  };
  const signal = AbortSignal.timeout(5_000);
  assert.equal(await buyerKnowsToken(origin, TOKEN, signal, watched), true);
  assert.equal(
    await buyerKnowsToken(origin, 'another-token', signal, watched),
    false,
  );
  assert.equal(seen.length, 2);
  assert.ok(!seen.join().includes(TOKEN));
});

void test('a buyer from before the proof is asked without the token and gives no sizes', async (t) => {
  const received: string[] = [];
  const limits = await limitsFrom(t, (request, response) => {
    received.push(JSON.stringify(request.headers));
    response.writeHead(HTTP_STATUS.unauthorized).end();
  });
  assert.equal(received.length, 1);
  assert.ok(!received.join().includes(TOKEN));
  assert.equal(limits.size, 0);
});

void test('a refused read is not a model list', async (t) => {
  const limits = await limitsFrom(
    t,
    buyer((_request, response) =>
      response
        .writeHead(HTTP_STATUS.unauthorized)
        .end(JSON.stringify({ data: [row('good', 32_768, 4096)] })),
    ),
  );
  assert.equal(limits.size, 0);
});

void test('an answer that never ends is cut off at a fixed size', async (t) => {
  let sent = 0;
  const chunk = Buffer.alloc(65_536, 32);
  const limits = await limitsFrom(
    t,
    buyer((_request, response) => {
      const push = () => {
        while (!response.destroyed) {
          sent += chunk.length;
          if (sent > 64 * 1024 * 1024) return void response.end();
          if (!response.write(chunk)) return void response.once('drain', push);
        }
      };
      push();
    }),
  );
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
