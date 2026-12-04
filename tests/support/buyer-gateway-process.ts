import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { STOP_MESSAGE } from '@gyblos/runtime/process';
import { restrictDirectory } from '@gyblos/runtime/windows-acl';

import { gatewayLatch } from './buyer-gateway-upstream';

export async function gatewayProcess(
  t: TestContext,
  port: number,
  managedPort?: number,
) {
  const directory = await mkdtemp(
    join(await realpath(tmpdir()), 'gyblos-gateway-process-'),
  );
  if (managedPort !== undefined) {
    if (process.platform === 'win32') await restrictDirectory(directory);
    await writeFile(
      join(directory, 'buyer-gateway.env'),
      `GYBLOS_GATEWAY_PORT=${managedPort}\nGYBLOS_GATEWAY_UPSTREAM_PORT=${port}\n`,
      { mode: 0o600 },
    );
  }
  const child = spawn(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      '--import',
      'data:text/javascript,' +
        encodeURIComponent(
          'import {observeConnectionRefusal} from ' +
            JSON.stringify(
              new URL('./buyer-gateway-connection.ts', import.meta.url).href,
            ) +
            ';observeConnectionRefusal();',
        ),
      fileURLToPath(new URL('../../apps/node/src/bin.ts', import.meta.url)),
      'buyer',
      'gateway',
      'start',
      ...(managedPort === undefined
        ? ['--port', '0', '--upstream-port', String(port)]
        : ['--service-environment']),
      '--json',
    ],
    {
      cwd: directory,
      env: {
        ...process.env,
        GYBLOS_HOME: directory,
        GYBLOS_LAB_HOME: join(directory, 'lab'),
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  const exited = once(child, 'exit');
  const refused = gatewayLatch<void>();
  child.on('message', (value) => {
    if (value === 'buyer-connection-refused') refused.resolve();
  });
  let stderr = '';
  assert.ok(child.stderr && child.stdout);
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
    await exited;
    await rm(directory, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout });
  const first = await lines[Symbol.asyncIterator]().next();
  lines.close();
  assert.ok(typeof first.value === 'string');
  const ready: unknown = JSON.parse(first.value);
  assert.ok(ready && typeof ready === 'object' && 'ok' in ready);
  return {
    ready,
    refused: refused.promise,
    url() {
      assert.ok('url' in ready && typeof ready.url === 'string');
      assert.match(ready.url, /^http:\/\/127\.0\.0\.1:\d+$/);
      return ready.url;
    },
    directory,
    stderr: () => stderr,
    exited,
    stop: () => child.send(STOP_MESSAGE),
    running: () => child.exitCode === null && child.signalCode === null,
  };
}
