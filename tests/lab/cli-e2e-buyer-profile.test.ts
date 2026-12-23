import assert from 'node:assert/strict';
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { test } from 'node:test';

import { CHAT_COMMANDS } from '@gyblos/buyer/constants';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { acceptanceIssuer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import {
  buyerProofBytes,
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_LIMITS as LIMIT,
  BUYER_AUTH_ROUTES as PATH,
  BUYER_AUTH_STATUS as STATUS,
} from '@gyblos/protocol/buyer-auth';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { genesisRpc } from '../support/cli-e2e-genesis-rpc';
import {
  cliE2eEnvironment,
  cliE2eRun,
  cliE2eStart,
} from '../support/cli-e2e-process';
import { cliE2eUntil } from '../support/cli-e2e-wait';

async function authStub(issuer: ReturnType<typeof acceptanceIssuer>) {
  const routes: string[] = [];
  let nodeId = '';
  let completes = 0;
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body: Record<string, unknown> = JSON.parse(
      Buffer.concat(chunks).toString('utf8'),
    );
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      response.end(JSON.stringify(value));
    };
    if (request.url === PATH.START) {
      routes.push('start');
      nodeId = String(body.buyerNodeId);
      return reply(200, {
        deviceToken: 'ab'.repeat(32),
        userCode: 'DEMO-TEST',
        verificationUri: LIMIT.verificationUri,
        expiresIn: 900,
        interval: 1,
      });
    }
    if (request.url !== PATH.COMPLETE) {
      routes.push('unexpected');
      return reply(404, { error: ERROR.INVALID });
    }
    const key = createPublicKey({
      key: {
        kty: 'OKP',
        crv: 'Ed25519',
        x: Buffer.from(nodeId, 'hex').toString('base64url'),
      },
      format: 'jwk',
    });
    const signed = verify(
      null,
      buyerProofBytes(PATH.COMPLETE, nodeId, String(body.deviceToken)),
      key,
      Buffer.from(String(body.nodeProof), 'hex'),
    );
    if (!signed) {
      routes.push('complete:unauthorized');
      return reply(401, { error: ERROR.UNAUTHORIZED });
    }
    completes += 1;
    if (completes === 1) {
      routes.push('complete:unavailable');
      return reply(503, { error: ERROR.UNAVAILABLE });
    }
    routes.push('complete:authorized');
    const now = Date.now();
    return reply(200, {
      status: STATUS.AUTHORIZED,
      accountId: '42',
      ...(await issuer.issue(nodeId, now)),
      refreshToken: randomBytes(32).toString('hex'),
      refreshExpiresAt: now + LIMIT.refreshMs,
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    routes,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

void test(
  'buyer profile commands refuse unattended login and missing profiles offline',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    try {
      const options = {
        cwd: workspace.root,
        env: cliE2eEnvironment(workspace.environment),
      };
      const login = await cliE2eRun(['buyer', 'login', '--json'], options);
      assert.equal(login.code, 1);
      assert.match(login.stdout, /CLI_USAGE/);
      const status = await cliE2eRun(['buyer', 'whoami'], options);
      assert.equal(status.code, 1);
      assert.match(status.stderr, /buyer init/);
      const logout = await cliE2eRun(['buyer', 'logout', '--all'], options);
      assert.equal(logout.code, 1);
      assert.match(logout.stderr, /buyer init/);
    } finally {
      await workspace.close();
    }
  },
);

void test(
  'buyer login completes after one transient COMPLETE failure',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    const issuer = acceptanceIssuer();
    const stub = await authStub(issuer);
    const rpc = await genesisRpc(solanaChain(SOLANA_NETWORKS.MAINNET).genesis);
    try {
      const init = await cliE2eRun(['buyer', 'init', '--json'], {
        cwd: workspace.root,
        env: cliE2eEnvironment({
          ...workspace.environment,
          GYBLOS_RPC_URL: rpc.url,
        }),
      });
      assert.equal(init.code, 0, init.stderr);
      await issuer.login(workspace.environment);
      const login = await cliE2eRun(['buyer', 'login'], {
        cwd: workspace.root,
        env: cliE2eEnvironment({
          ...workspace.environment,
          GYBLOS_RPC_URL: rpc.url,
          [CLI_E2E_ENV.issuer]: issuer.publicKey,
          [CLI_E2E_ENV.buyerAuth]: stub.url,
          [CLI_E2E_ENV.terminal]: '1',
          [CLI_E2E_ENV.stderrTerminal]: '1',
        }),
      });
      assert.equal(login.code, 0, login.stderr);
      assert.match(
        login.stderr,
        /Open https:\/\/github\.com\/login\/device and enter DEMO-TEST\./,
      );
      assert.match(login.stdout, /Signed in with GitHub account 42\./);
      assert.deepEqual(stub.routes, [
        'start',
        'complete:unavailable',
        'complete:authorized',
      ]);
    } finally {
      await stub.close();
      await rpc.close();
      await workspace.close();
    }
  },
);

void test(
  'buyer init ends with the sign-in that chat needs, then the chat, and both work in that order',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    const issuer = acceptanceIssuer();
    const stub = await authStub(issuer);
    const rpc = await genesisRpc(solanaChain(SOLANA_NETWORKS.MAINNET).genesis);
    try {
      const options = {
        cwd: workspace.root,
        env: cliE2eEnvironment({
          ...workspace.environment,
          GYBLOS_RPC_URL: rpc.url,
          [CLI_E2E_ENV.issuer]: issuer.publicKey,
          [CLI_E2E_ENV.buyerAuth]: stub.url,
          [CLI_E2E_ENV.terminal]: '1',
          [CLI_E2E_ENV.stderrTerminal]: '1',
        }),
      };
      const init = await cliE2eRun(['buyer', 'init'], {
        ...options,
        answers: ['', 'y'],
      });
      assert.equal(init.code, 0, init.stderr);
      const last = init.stdout.trimEnd().split('\n').at(-1);
      assert.equal(
        last,
        'Next: run `gyblos buyer login` to sign in with GitHub, then `gyblos buyer chat`.',
      );
      assert.doesNotMatch(init.stdout, /tokenizer|Positive-price|ceiling/i);
      const early = await cliE2eRun(['buyer', 'chat'], options);
      assert.equal(early.code, 1);
      assert.match(early.stderr, /gyblos buyer login/);
      const signingIn = cliE2eStart(['buyer', 'login'], options);
      await cliE2eUntil(
        async () => signingIn.stderr().includes('[y/N]') || undefined,
        () => signingIn.finished()?.stderr,
        'sign-in confirmation',
      );
      signingIn.child.stdin.end('y\n');
      const login = await signingIn.exited;
      assert.equal(login.code, 0, login.stderr);
      const chat = await cliE2eRun(['buyer', 'chat'], {
        ...options,
        answers: [CHAT_COMMANDS.EXIT],
      });
      assert.equal(chat.code, 0, chat.stderr);
      assert.match(chat.stdout, /free quotes only/);
    } finally {
      await stub.close();
      await rpc.close();
      await workspace.close();
    }
  },
);
