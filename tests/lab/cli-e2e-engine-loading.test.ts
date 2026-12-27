import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { FILE_MODES, LOCALHOST, SELLER_READINESS } from '@gyblos/config';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { engineWarmups } from '../support/cli-e2e-engine';
import { CLI_E2E_OFFERS, cliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { until } from '../support/rpc-route';

const listen = (server: Server, port: number) =>
  new Promise<number>((resolve) =>
    server.listen(port, LOCALHOST, () => {
      resolve((server.address() as AddressInfo).port);
    }),
  );
const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

void test(
  'a seller started before its engine waits, says why in seller status, and serves once the engine answers',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    let engine: Server | undefined;
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.FREE);
      assert.equal((await seller.current().stop()).code, 0);
      const reserved = createServer();
      const port = await listen(reserved, 0);
      await close(reserved);
      const config = seller.env.GYBLOS_CONFIG!;
      const upstream = new URL(seller.engine.base);
      await writeFile(
        config,
        (await readFile(config, 'utf8')).replaceAll(
          upstream.host,
          `${LOCALHOST}:${port}`,
        ),
        { mode: FILE_MODES.privateFile },
      );
      const started = seller.start();
      started.catch(() => undefined);
      await until(async () => {
        const status = await seller.status().catch(() => undefined);
        return JSON.stringify(status)?.includes('"waiting"');
      }, CLI_E2E.stepMs);
      const { code, stdout: shown } = await seller.run(['seller', 'status']);
      assert.equal(code, 1);
      assert.match(shown, /^Result: NOT_CONFIRMED$/m);
      assert.match(
        shown,
        /It was waiting for the engine: ENGINE_UNAVAILABLE \(/,
      );
      engine = createServer((incoming, response) => {
        incoming.pipe(
          request(
            new URL(incoming.url!, upstream),
            { method: incoming.method, headers: incoming.headers },
            (answer) => {
              response.writeHead(answer.statusCode!, answer.headers);
              answer.pipe(response);
            },
          ),
        );
      });
      await listen(engine, port);
      const running = await started;
      const stopped = await running.stop();
      assert.equal(stopped.code, 0);
      assert.match(
        stopped.stderr,
        /^gyblos seller: waiting for the engine: ENGINE_UNAVAILABLE \(.+\)\n$/,
      );
      assert.equal(host.externalBlocked(), false);
    } finally {
      if (engine) await close(engine);
      await host.close();
    }
  },
);

void test(
  "a seller's own engine warmups are not counted as questions it answered",
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost({ [CLI_E2E_ENV.readinessTickMs]: '200' });
    try {
      const seller = await host.seller();
      assert.equal(engineWarmups(seller.engine.seen), 1);
      await host.advance(SELLER_READINESS.renewBeforeMs + 1000);
      await until(
        () => Promise.resolve(engineWarmups(seller.engine.seen) > 1),
        CLI_E2E.stepMs,
      );
      assert.equal(seller.generations(), 0);
    } finally {
      await host.close();
    }
  },
);
