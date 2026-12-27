import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { MODEL_IDS } from '@gyblos/protocol/constants';

const RUNTIME = import.meta.resolve('@gyblos/runtime');
const MODULES = {
  '@gyblos/node':
    'export const createNode=()=>({async start(){},async stop(){}});',
  '@gyblos/node/artifacts': 'export const prepareModelTokenizer=async()=>{};',
  '@gyblos/runtime': `export * from ${JSON.stringify(RUNTIME)};export const shutdownSignal=()=>({signalled:Promise.resolve(),dispose(){}});`,
} as const;

function runEntry(args: readonly string[], cwd: string) {
  const bin = new URL('../apps/node/src/bin.ts', import.meta.url).href;
  const program = `import {registerHooks} from 'node:module';
const modules=${JSON.stringify(MODULES)};
registerHooks({resolve(name,context,next){
const source=modules[name];
if(source)return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
return next(name,context);
}});
process.argv.push('bin',...${JSON.stringify(args)});
await import(${JSON.stringify(bin)});`;
  return spawnSync(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      '--input-type=module',
      '-e',
      program,
    ],
    {
      cwd,
      encoding: 'utf8',
      timeout: 10_000,
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    },
  );
}

async function withEntryRun(
  use: (run: (args: readonly string[]) => ReturnType<typeof runEntry>) => void,
) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-node-entry-'));
  try {
    use((args) => runEntry(args, directory));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

void test('start, tokenizer and --version refuse extra arguments with usage', async () => {
  await withEntryRun((run) => {
    for (const args of [
      ['start'],
      ['seller', 'start', '--config', '/tmp/other.toml'],
      ['tokenizer', 'extra'],
      ['tokenizer', '--model', 'no-pinned-tokenizer'],
      ['tokenizer', '--model', 'no-pinned-tokenizer', '--json'],
      ['--version', 'extra'],
    ]) {
      const result = run(args);
      assert.ifError(result.error);
      assert.equal(result.status, 1, args.join(' '));
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^Usage: gyblos <command>/);
      assert.match(result.stderr, /gyblos buyer <command>/);
    }
  });
});

void test('start, tokenizer and --version still run without extra arguments', async () => {
  await withEntryRun((run) => {
    const started = run(['seller', 'start']);
    assert.ifError(started.error);
    assert.equal(started.status, 0, started.stderr);
    assert.equal(started.stdout, '');
    assert.equal(started.stderr, '');
    const tokenizer = run(['tokenizer']);
    assert.ifError(tokenizer.error);
    assert.equal(tokenizer.status, 0, tokenizer.stderr);
    assert.match(tokenizer.stdout, /Pinned tokenizer verified\./);
    assert.equal(tokenizer.stderr, '');
    const selected = run([
      'tokenizer',
      '--model',
      MODEL_IDS.QWEN3_6_35B_A3B,
      '--json',
    ]);
    assert.ifError(selected.error);
    assert.equal(selected.status, 0, selected.stderr);
    assert.match(selected.stdout, /"tokenizer": "verified"/);
    assert.equal(selected.stderr, '');
    const version = run(['--version']);
    assert.ifError(version.error);
    assert.equal(version.status, 0, version.stderr);
    assert.equal(version.stdout, 'source\n');
    assert.equal(version.stderr, '');
  });
});

void test('gyblos buyer routes to the buyer command line', async () => {
  await withEntryRun((run) => {
    const help = run(['buyer', '--help']);
    assert.ifError(help.error);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /^Usage: gyblos buyer <command>/);
    for (const args of [['buyer'], ['buyer', 'no-such-command']]) {
      const result = run(args);
      assert.ifError(result.error);
      assert.equal(result.status, 1, args.join(' '));
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^Usage: gyblos buyer <command>/);
    }
  });
});
