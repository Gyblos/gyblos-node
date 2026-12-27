import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { realSandbox } from '../support/coding-agents/real/sandbox';
import {
  checkRealTask,
  writeRealTask,
} from '../support/coding-agents/real/task';

const MAY_CONTROL_THE_SCREEN = [
  'import ctypes',
  "c = ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')",
  'print(int(c.CGPreflightPostEventAccess() & 1), int(c.CGPreflightScreenCaptureAccess() & 1), int(c.AXIsProcessTrusted() & 1))',
].join('; ');
const KEY = `sk-synthetic-${randomUUID()}`;

void test(
  'the work is checked away from the agent, and only a full pass is correct',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const run = await mkdtemp('/tmp/gyblos-real-check-');
    t.after(() => rm(run, { recursive: true, force: true }));
    const outside = await mkdtemp(join(tmpdir(), 'gyblos-real-outside-'));
    t.after(() => rm(outside, { recursive: true, force: true }));
    await writeFile(join(outside, 'private.txt'), 'private');
    const cwd = join(run, 'task-1');
    await mkdir(cwd);
    await writeRealTask(cwd);
    await symlink(outside, join(run, 'checked'));
    await symlink(join(outside, 'private.txt'), join(cwd, 'src/linked.ts'));
    await writeFile(join(cwd, 'src/berths.ts'), 'process.exit(0);\n');
    await writeFile(join(cwd, 'src/closed.ts'), '', { mode: 0 });
    const checked = await checkRealTask(cwd, run);
    assert.equal(checked.correct, false, checked.tests);
    assert.ok(checked.testsUnchanged);
    assert.deepEqual(await readdir(outside), ['private.txt']);
    assert.deepEqual(checked.source.map(({ name }) => name).sort(), [
      'berths.ts',
      'clock.ts',
      'report.ts',
      'shift.ts',
    ]);
    await rm(join(cwd, 'src'), { recursive: true });
    assert.equal((await checkRealTask(cwd, run)).correct, false);
    await symlink(outside, join(cwd, 'src'));
    assert.deepEqual((await checkRealTask(cwd, run)).source, []);
    await rm(cwd, { recursive: true });
    assert.equal((await checkRealTask(cwd, run)).correct, false);
  },
);

void test(
  'a command of the model cannot leave the folder of its run',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const run = await mkdtemp('/tmp/gyblos-real-sandbox-');
    t.after(() => rm(run, { recursive: true, force: true }));
    const outside = await mkdtemp('/tmp/gyblos-real-outside-');
    t.after(() => rm(outside, { recursive: true, force: true }));
    const secret = join(outside, 'synthetic.env');
    await writeFile(secret, KEY);
    const other = createServer((_request, response) => response.end(KEY));
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    t.after(() => other.close());
    const address = other.address();
    assert.ok(address && typeof address === 'object');
    const holder = spawn(
      process.execPath,
      ['-e', 'setInterval(() => undefined, 1000)'],
      { stdio: 'ignore' },
    );
    t.after(() => holder.kill());
    const profile = realSandbox(run, [1]);
    const shell = (command: string) =>
      promisify(execFile)(
        '/usr/bin/sandbox-exec',
        ['-p', profile, '/bin/sh', '-c', command],
        { cwd: run },
      ).then(
        ({ stdout }) => stdout,
        () => 'refused',
      );
    assert.equal(await shell('echo x > in && cat in'), 'x\n');
    for (const command of [
      `cat ${secret}`,
      `ls ${homedir()}`,
      `echo x > ${join(outside, 'written')}`,
      `kill -0 ${process.pid}`,
      `curl -s -m 3 http://127.0.0.1:${address.port}`,
      'curl -s -m 3 https://example.com',
      'ls /private/var/tmp',
      'cat < /dev/ttys000',
    ])
      assert.equal(await shell(command), 'refused', command);
    assert.equal(
      await shell(`python3 -c "${MAY_CONTROL_THE_SCREEN}" 2>/dev/null; true`),
      '0 0 0\n',
    );
    const attached = await shell(
      `lldb --batch -p ${holder.pid} -o 'process status' 2>&1; true`,
    );
    assert.doesNotMatch(attached, /stopped|SIGSTOP/, attached);
  },
);
