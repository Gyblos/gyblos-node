import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { run } from '@gyblos/node-app/buyer-gateway-cli';
import type { ServiceSystem } from '@gyblos/node-app/cli-service';
import { servicePlan } from '@gyblos/node-app/service';
import * as constants from '@gyblos/node-app/constants';
import { GATEWAY_REQUEST_BACKSTOP_MS } from '@gyblos/buyer/gateway-constants';

import { syntheticBuyer } from './support/buyer-gateway-upstream';

for (const platform of ['linux', 'darwin'] as const) {
  void test(`gateway service on ${platform} validates its private environment and renders its drain timeout`, async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'gyblos-gateway-service-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const upstream = await syntheticBuyer();
    t.after(() => upstream.close());
    const envFile = join(home, 'buyer-gateway.env');
    const commands: string[][] = [];
    const system: ServiceSystem = {
      platform, uid: 501, accountHome: home, launcher: '/opt/gyblos', repository: '/opt', nodePath: '/opt/node',
      run: async (args) => {commands.push([...args]); return 0;},
      windowsUser: async () => '', stopWindowsService: async () => false, windowsTaskRunning: async () => false, launchAgentLoaded: async () => false,
    };
    let output = '';
    const stream = { write: (line: string) => {output += line;} };
    const io = {out: stream, err: stream, environment: {GYBLOS_HOME: home}, service: system};
    await writeFile(envFile, 'PATH=private-canary\n', {mode: 0o600});
    assert.equal(await run(['service','install','--dry-run'], io), 1);
    assert.match(output, /SERVICE_ENVIRONMENT_RESERVED/);
    assert.doesNotMatch(output, /private-canary/);
    await writeFile(envFile, `GYBLOS_GATEWAY_UPSTREAM_PORT=${upstream.port}\n`);
    assert.equal(await run(['service','install','--dry-run'], io), 0, output);
    assert.deepEqual(commands, []);
    const timeout = platform === 'linux' ? /TimeoutStopSec=(\d+)/ : /ExitTimeOut<\/key>\s*<integer>(\d+)/;
    assert.ok(Number(timeout.exec(output)?.[1]) * 1000 > GATEWAY_REQUEST_BACKSTOP_MS);
    assert.match(output, /gyblos-buyer-gateway.service|com.gyblos.buyer-gateway/);
    assert.match(output, /buyer gateway start|<string>gateway<\/string>/);
    assert.equal(await readFile(envFile,'utf8'), `GYBLOS_GATEWAY_UPSTREAM_PORT=${upstream.port}\n`);
  });
}
void test('gateway scheduled task runs its own supervisor at user logon', () => {
  const home = 'C:\\Users\\ana';
  const plan = servicePlan({kind: constants.SERVICE_KINDS.SCHEDULED_TASK, accountHome: home, home, uid: -1, windowsUser:'S-1-5-21-1', nodePath:home, repository:home, launcher:home+'\\gyblos.cmd', config:home+'\\config.toml', environmentFile:home+'\\buyer-gateway.env', logFile:home+'\\buyer-gateway.log', memoryMax:'3G', cpuQuota:'100%'}, constants.BUYER_GATEWAY_SERVICE);
  assert.match(plan.contents, /LogonTrigger/);
  assert.match(plan.extra![0]!.contents, /buyer gateway service-run/);
  assert.match(plan.path, /buyer-gateway-task.xml$/);
});
