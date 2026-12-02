import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { GATEWAY_REQUEST_BACKSTOP_MS } from '@gyblos/buyer/gateway-constants';
import { run } from '@gyblos/node-app/buyer-gateway-cli';
import { BUYER_GATEWAY_SERVICE } from '@gyblos/node-app/buyer-gateway-service-constants';
import type { ServiceSystem } from '@gyblos/node-app/cli-service';
import { SERVICE_KINDS } from '@gyblos/node-app/constants';
import { servicePlan } from '@gyblos/node-app/service';
import { defaultStatusSystem } from '@gyblos/node-app/status-system';

import { gatewayProcess } from './support/buyer-gateway-process';
import {
  gatewayLatch,
  syntheticBuyer,
  unusedPort,
  UPSTREAM_MODES,
} from './support/buyer-gateway-upstream';

for (const platform of ['linux', 'darwin'] as const) {
  void test(
    `gateway service on ${platform} validates its private environment and renders its drain timeout`,
    { skip: process.platform === 'win32' },
    async (t) => {
      const home = await mkdtemp(join(tmpdir(), 'gyblos-gateway-service-'));
      t.after(() => rm(home, { recursive: true, force: true }));
      const upstream = await syntheticBuyer();
      t.after(() => upstream.close());
      const envFile = join(home, 'buyer-gateway.env');
      const listener = createServer((_req, response) =>
        response.writeHead(200).end(),
      );
      listener.listen(0, '127.0.0.1');
      await once(listener, 'listening');
      const address = listener.address();
      assert.ok(address && typeof address === 'object');
      await new Promise<void>((done) => listener.close(() => done()));
      t.after(() => {
        listener.closeAllConnections();
        listener.close();
      });
      const settings = `GYBLOS_GATEWAY_UPSTREAM_PORT=${upstream.port}\nGYBLOS_GATEWAY_PORT=${address.port}\nGYBLOS_GATEWAY_PUBLIC_ORIGIN=https://gateway.invalid\n`;
      const commands: string[][] = [];
      const system: ServiceSystem = {
        platform,
        uid: 501,
        accountHome: home,
        launcher: '/opt/gyblos',
        repository: '/opt',
        nodePath: '/opt/node',
        run: async (args) => {
          if (platform === 'linux' && args.includes('enable'))
            assert.equal(
              (await lstat(join(home, 'buyer-gateway'))).mode & 0o777,
              0o700,
            );
          commands.push([...args]);
          if (
            !listener.listening &&
            (args.includes('enable') || args.includes('bootstrap'))
          ) {
            listener.listen(address.port, '127.0.0.1');
            await once(listener, 'listening');
          }
          return 0;
        },
        windowsUser: async () => '',
        stopWindowsService: async () => false,
        windowsTaskRunning: async () => false,
        launchAgentLoaded: async () => false,
      };
      let output = '';
      const stream = {
        write: (line: string) => {
          output += line;
        },
      };
      const io = {
        out: stream,
        err: stream,
        environment: { GYBLOS_HOME: home },
        service: system,
      };
      await writeFile(envFile, 'PATH=private-canary\n', { mode: 0o600 });
      assert.equal(await run(['service', 'install', '--dry-run'], io), 1);
      assert.match(output, /SERVICE_ENVIRONMENT_RESERVED/);
      assert.doesNotMatch(output, /private-canary/);
      await writeFile(envFile, settings);
      await chmod(envFile, 0o644);
      assert.equal(await run(['service', 'install', '--dry-run'], io), 1);
      assert.match(output, /SERVICE_ENVIRONMENT_UNREADABLE/);
      await chmod(envFile, 0o600);
      upstream.setMode(UPSTREAM_MODES.FREE);
      assert.equal(await run(['service', 'install', '--dry-run'], io), 1);
      assert.match(output, /SERVICE_DOCTOR_NOT_READY/);
      upstream.setMode(UPSTREAM_MODES.PAID);
      assert.equal(
        await run(['service', 'install', '--dry-run'], io),
        0,
        output,
      );
      assert.equal(commands.length, 0);
      if (platform === 'linux') {
        assert.deepEqual(
          output
            .split('\n')
            .filter((line) => line.startsWith('ReadWritePaths=')),
          [`ReadWritePaths="${join(home, 'buyer-gateway')}"`],
        );
        await assert.rejects(lstat(join(home, 'buyer-gateway')), {
          code: 'ENOENT',
        });
      }
      const timeout =
        platform === 'linux'
          ? /TimeoutStopSec=(\d+)/
          : /ExitTimeOut<\/key>\s*<integer>(\d+)/;
      assert.ok(
        Number(timeout.exec(output)?.[1]) * 1000 > GATEWAY_REQUEST_BACKSTOP_MS,
      );
      assert.match(
        output,
        /gyblos-buyer-gateway.service|com.gyblos.buyer-gateway/,
      );
      assert.match(output, /buyer gateway start|<string>gateway<\/string>/);
      assert.equal(await readFile(envFile, 'utf8'), settings);
      if (platform === 'linux') {
        const buyer = join(home, 'buyer');
        const gateway = join(home, 'buyer-gateway');
        await mkdir(buyer, { mode: 0o700 });
        await symlink(buyer, gateway);
        output = '';
        assert.equal(await run(['service', 'install'], io), 1);
        assert.match(output, /SERVICE_ENVIRONMENT_UNREADABLE/);
        assert.equal(commands.length, 0);
        assert.deepEqual(await readdir(buyer), []);
        await rm(gateway);
      }
      const realFetch = globalThis.fetch;
      let publicProbes = 0;
      t.mock.method(
        globalThis,
        'fetch',
        async (input: string, init: RequestInit) => {
          if (new URL(input).hostname !== 'gateway.invalid')
            return realFetch(input, init);
          publicProbes++;
          assert.equal(init.method, 'POST');
          assert.equal(init.headers, undefined);
          assert.equal(init.redirect, 'error');
          assert.equal(new URL(input).pathname, '/v1/chat/completions');
          return new Response(null, { status: 401 });
        },
      );
      assert.equal(await run(['service', 'install'], io), 0, output);
      assert.equal(publicProbes, 1);
      output = '';
      assert.equal(await run(['service', 'install'], io), 1);
      assert.match(output, /SERVICE_ALREADY_INSTALLED/);
      assert.doesNotMatch(output, /SERVICE_DOCTOR_NOT_READY/);
      if (platform === 'darwin' && process.platform === 'darwin')
        execFileSync('/usr/bin/plutil', [
          '-lint',
          join(home, 'Library/LaunchAgents/com.gyblos.buyer-gateway.plist'),
        ]);
      let probe: readonly string[] = [];
      output = '';
      assert.equal(
        await run(['status', '--json'], {
          ...io,
          status: {
            ...defaultStatusSystem(),
            platform,
            uid: 501,
            accountHome: home,
            probe: async (args) => {
              probe = args;
              return { code: 0, output: '\tstate = running' };
            },
          },
        }),
        0,
      );
      assert.match(output, /"service":"active"/);
      assert.match(
        probe.join(' '),
        /gyblos-buyer-gateway.service|com.gyblos.buyer-gateway/,
      );
      assert.equal(await run(['service', 'restart'], io), 0, output);
      assert.equal(await run(['service', 'uninstall'], io), 0, output);
      assert.deepEqual(
        commands.map((cmd) =>
          cmd.slice(0, platform === 'linux' ? 3 : 2).join(' '),
        ),
        platform === 'linux'
          ? [
              'systemctl --user daemon-reload',
              'systemctl --user enable',
              'systemctl --user restart',
              'systemctl --user disable',
              'systemctl --user daemon-reload',
            ]
          : [
              'launchctl bootstrap',
              'launchctl bootout',
              'launchctl bootstrap',
              'launchctl bootout',
            ],
      );
      assert.equal(upstream.started, 0);
    },
  );
}
void test('gateway scheduled task runs its own supervisor at user logon', () => {
  const home = 'C:\\Users\\ana';
  const plan = servicePlan(
    {
      kind: SERVICE_KINDS.SCHEDULED_TASK,
      accountHome: home,
      home,
      uid: -1,
      windowsUser: 'S-1-5-21-1',
      nodePath: home,
      repository: home,
      launcher: home + '\\gyblos.cmd',
      config: home + '\\config.toml',
      environmentFile: home + '\\buyer-gateway.env',
      logFile: home + '\\buyer-gateway.log',
      memoryMax: '3G',
      cpuQuota: '100%',
    },
    BUYER_GATEWAY_SERVICE,
  );
  const task = plan.enable[0]?.[3];
  assert.match(task ?? '', /^Gyblos\\BuyerGateway-[a-f0-9]{16}$/);
  assert.deepEqual(plan.enable, [
    ['schtasks.exe', '/Create', '/TN', task, '/XML', plan.path],
    ['schtasks.exe', '/Run', '/TN', task],
  ]);
  assert.deepEqual(plan.restart, [['schtasks.exe', '/Run', '/TN', task]]);
  assert.deepEqual(plan.disable, [
    ['schtasks.exe', '/Delete', '/TN', task, '/F'],
  ]);
  assert.match(plan.contents, /LeastPrivilege/);
  assert.match(plan.contents, /LogonTrigger/);
  assert.match(plan.extra![0]!.contents, /buyer gateway service-run/);
  assert.match(plan.path, /buyer-gateway-task.xml$/);
});

void test(
  'managed gateway keeps a dispatched stream alive across repeated supervisor stop messages',
  { timeout: 60_000 },
  async (t) => {
    const buyer = await syntheticBuyer();
    t.after(() => buyer.close());
    const edge = await gatewayProcess(t, buyer.port, await unusedPort());
    const release = gatewayLatch<void>();
    buyer.setHandler(async (_request, response) => {
      response.writeHead(200);
      response.write('first');
      await release.promise;
      response.end('last');
    });
    const response = await fetch(edge.url() + '/v1/responses', {
      method: 'POST',
      headers: { authorization: 'Bearer gyb_' + 'S'.repeat(43) },
      body: 'synthetic',
    });
    assert.equal(response.status, 200);
    edge.stop();
    edge.stop();
    await new Promise<void>((done) => setTimeout(done, 100));
    release.resolve();
    assert.equal(await response.text(), 'firstlast');
    assert.equal((await edge.exited)[0], 0);
    assert.equal(buyer.started, 1);
  },
);
