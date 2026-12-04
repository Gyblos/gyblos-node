import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { run } from '@gyblos/node-app/buyer-gateway-cli';
import { BUYER_GATEWAY_SERVICE } from '@gyblos/node-app/buyer-gateway-service-constants';
import { defaultServiceSystem } from '@gyblos/node-app/cli-service';
import { taskLocation } from '@gyblos/node-app/service-windows';
import { restrictDirectory } from '@gyblos/runtime/windows-acl';

import {
  syntheticBuyer,
  UPSTREAM_MODES,
} from './support/buyer-gateway-upstream';

async function fixture(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-gateway-errors-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  if (process.platform === 'win32') await restrictDirectory(home);
  const output: string[] = [];
  const stream = { write: (text: string) => output.push(text) };
  return {
    home,
    output,
    io: { out: stream, err: stream, environment: { GYBLOS_HOME: home } },
  };
}

void test('managed start identifies the private settings file and preserves its error code', async (t) => {
  const { home, output, io } = await fixture(t);
  await writeFile(join(home, 'buyer-gateway.env'), 'PATH=private-canary\n', {
    mode: 0o600,
  });
  assert.equal(await run(['start', '--service-environment', '--json'], io), 1);
  assert.deepEqual(JSON.parse(output[0]!), {
    ok: false,
    code: 'SERVICE_ENVIRONMENT_RESERVED',
  });
  assert.match(output[1]!, /buyer-gateway\.env/);
  assert.doesNotMatch(output.join(''), /private-canary/);
});

void test('managed start rejects each conflicting foreground option before probing the buyer', async (t) => {
  const { home, output, io } = await fixture(t);
  const buyer = await syntheticBuyer({ mode: UPSTREAM_MODES.FREE });
  t.after(() => buyer.close());
  await writeFile(
    join(home, 'buyer-gateway.env'),
    `GYBLOS_GATEWAY_UPSTREAM_PORT=${buyer.port}\n`,
    { mode: 0o600 },
  );
  for (const flags of [
    ['--port', '4034'],
    ['--upstream-port', '4033'],
    ['--client-address-mode', 'forwarded'],
  ]) {
    output.length = 0;
    assert.equal(
      await run(['start', '--service-environment', ...flags, '--json'], io),
      1,
    );
    assert.deepEqual(JSON.parse(output[0]!), {
      ok: false,
      code: 'GATEWAY_OPTIONS_INVALID',
    });
  }
  assert.equal(buyer.received.length, 0);
});

for (const failure of ['pipe', 'query'] as const) {
  void test(`Windows gateway stop preserves the definition on ${failure} failure`, async (t) => {
    const { home, io, output } = await fixture(t);
    const cwd = process.cwd();
    process.chdir(home);
    try {
      const accountHome =
        process.platform === 'win32' ? home : 'C:\\Users\\fixture';
      const location = taskLocation(accountHome, BUYER_GATEWAY_SERVICE);
      await mkdir(dirname(location.path), { recursive: true });
      await writeFile(location.path, 'fixture');
      const service = {
        ...defaultServiceSystem(io.environment),
        platform: 'win32' as const,
        accountHome,
        stopWindowsService: async () => {
          if (failure === 'pipe') throw new Error('private-canary');
          return false;
        },
        windowsTaskRunning: async () => {
          throw new Error('private-canary');
        },
        run: async () => assert.fail('must preserve the running task'),
      };
      for (const command of ['uninstall', 'restart']) {
        output.length = 0;
        assert.equal(await run(['service', command], { ...io, service }), 1);
        assert.match(output.join(''), /SERVICE_COMMAND_FAILED/);
        assert.doesNotMatch(output.join(''), /private-canary/);
        assert.equal(await readFile(location.path, 'utf8'), 'fixture');
      }
    } finally {
      process.chdir(cwd);
    }
  });
}
