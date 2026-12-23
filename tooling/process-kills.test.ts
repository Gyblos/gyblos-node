import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { killsByName } from './process-kills';
import { trackedPaths } from './typescript-only';

const OWN_FILES = ['tooling/process-kills.ts', 'tooling/process-kills.test.ts'];

void test('stopping processes by name or pattern is reported with its line', () => {
  for (const line of [
    'pkill -f "$D/"',
    'pkill node',
    'sudo killall Orca',
    '/usr/bin/pkill -f vite || true',
    "execFile('pkill', ['-f', pattern]);",
    "spawnSync('killall', [name]);",
    'taskkill /F /IM node.exe',
    "execFile('taskkill', ['/F', '/im', name]);",
    'kill $(pgrep -f vite)',
    'kill -9 `pgrep node`',
    'pgrep -f vite | xargs kill',
    "ps aux | grep vite | awk '{print $2}' | xargs kill -9",
    "kill $(ps aux | grep vite | awk '{print $2}')",
    'kill $(lsof -ti:3000)',
    'fuser -k 3000/tcp',
    'Stop-Process -Name node',
    'kill -9 -1',
    'kill -- -1',
  ])
    assert.deepEqual(killsByName(`first\n${line}\nlast`), [2], line);
});

void test('stopping one known process and listing processes are accepted', () => {
  for (const line of [
    "child.kill('SIGKILL');",
    'assert.ok(child.kill(), `pid ${pid} still runs`);',
    'kill "$(cat "$D/seller.pid")"',
    'process.kill(pid, 0);',
    'kill -0 "$pid"',
    'kill 4242',
    'kill -1 4242',
    'kill -INT 0',
    'Stop-Process -Id 4242',
    'taskkill /PID 4242',
    "pgrep -fl 'gyblos|seller start'",
    'const skillAll = true;',
  ])
    assert.deepEqual(killsByName(line), [], line);
});

void test('no tracked script or test stops processes by name or pattern', () => {
  const tracked = trackedPaths(
    execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }),
  );
  for (const path of OWN_FILES) assert.ok(tracked.includes(path));
  assert.deepEqual(
    tracked
      .filter(
        (path) =>
          !OWN_FILES.includes(path) &&
          !/\.mdx?$/.test(path) &&
          lstatSync(path).isFile(),
      )
      .flatMap((path) =>
        killsByName(readFileSync(path, 'utf8')).map(
          (line) => `${path}:${line}`,
        ),
      ),
    [],
  );
});
