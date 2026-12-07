import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { TAR } from '../../tooling/native-build';
import { REPOSITORY_ROOT } from './node-config-fixtures';

export const run = promisify(execFile);
export const VERSION = '0.0.0-fake.1';
export const NAME = `gyblos-${VERSION}-win32-x64`;
export const OWNER = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
export const FEE_PAYER = '11111111111111111111111111111113';
export const TOKEN = 'test-relay-token-for-the-installer-0123456789';
export const POWERSHELL = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);
export const WINDOWS = process.platform === 'win32';

export const FAKE_SELLER = [
  '@echo off',
  '>>"%GYBLOS_FAKE_LOG%" echo %*',
  'if defined GYBLOS_RPC_URL >>"%GYBLOS_FAKE_LOG%" echo rpc url=%GYBLOS_RPC_URL%',
  'if "%1"=="doctor" (',
  '  if not defined GYBLOS_RELAY_TOKEN exit /b 1',
  '  echo READY',
  `  echo   owner  ${OWNER}`,
  `  echo   fee payer  ${FEE_PAYER}  pays channel transactions once an offer has a price`,
  ')',
  'exit /b 0',
  '',
].join('\r\n');

const listen = (server: ReturnType<typeof createServer>, port: number) =>
  new Promise<number>((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () =>
      done((server.address() as AddressInfo).port),
    );
  });

export async function fixture(root: string) {
  const stage = join(root, 'stage');
  await mkdir(join(stage, NAME, 'bin'), { recursive: true });
  await writeFile(join(stage, NAME, 'bin', 'gyblos.cmd'), FAKE_SELLER);
  const releases = join(root, 'releases');
  await mkdir(releases);
  const archive = join(releases, `${NAME}.tar.gz`);
  await run(TAR, ['-czf', archive, '-C', stage, NAME]);
  await writeFile(`${archive}.sigstore.json`, '{}');
  const sha = createHash('sha256')
    .update(await readFile(archive))
    .digest('hex');
  const files = createServer((request, response) => {
    const file = (request.url ?? '')
      .replace(`/download/v${VERSION}/`, '')
      .replace('/latest/download/', '');
    readFile(join(releases, file)).then(
      (body) => response.end(body),
      () => {
        response.statusCode = 404;
        response.end();
      },
    );
  });
  const ollama = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      response.end(
        request.url === '/api/version' ? '{"version":"0.0.0"}' : '{}',
      );
    });
  });
  let url = '';
  let ollamaUrl = '';
  try {
    const port = await listen(files, 0);
    url = `http://127.0.0.1:${port}`;
    ollamaUrl = `http://127.0.0.1:${await listen(ollama, 0)}`;
  } catch (error) {
    files.close();
    ollama.close();
    throw error;
  }
  return {
    sha,
    url,
    ollamaUrl,
    releases,
    close: () => {
      files.close();
      ollama.close();
    },
  };
}

export async function pinned(root: string, sha: string, ollamaUrl: string) {
  const source = await readFile(join(REPOSITORY_ROOT, 'install.ps1'), 'utf8');
  const text = source
    .replace(/^\$NativeVersion = .*$/m, `$NativeVersion = '${VERSION}'`)
    .replace(/^\$NativeSha256 = .*$/m, `$NativeSha256 = '${sha}'`)
    .replace(/^\$Ollama = .*$/m, `$Ollama = '${ollamaUrl}'`);
  const path = join(root, 'install.ps1');
  await writeFile(path, text);
  return path;
}

export const ps1Env = (
  account: string,
  local: string,
  serverUrl: string,
  ollamaUrl: string,
  log: string,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv => ({
  SystemRoot: process.env.SystemRoot,
  PATH: process.env.PATH,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  OS: 'Windows_NT',
  PATHEXT: process.env.PATHEXT,
  PROCESSOR_ARCHITECTURE: 'AMD64',
  USERPROFILE: account,
  LOCALAPPDATA: local,
  GYBLOS_RELEASE_URL: serverUrl,
  GYBLOS_RELAY_TOKEN: TOKEN,
  GYBLOS_GUIDED: '0',
  GYBLOS_MODIFY_PATH: '0',
  GYBLOS_FAKE_LOG: log,
  PSModulePath: [
    join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'Modules',
    ),
    join(
      process.env.ProgramFiles ?? 'C:\\Program Files',
      'WindowsPowerShell',
      'Modules',
    ),
  ].join(';'),
  ...extra,
});

export const ps1 = (
  script: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  ...args: string[]
) =>
  run(
    POWERSHELL,
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
    { cwd, env },
  ).then(
    (result) => ({ code: 0, output: result.stdout + result.stderr }),
    (error: { code: number; stdout: string; stderr: string }) => ({
      code: error.code,
      output: error.stdout + error.stderr,
    }),
  );

export const commandsOf = async (log: string) =>
  (await readFile(log, 'utf8'))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.trim());

export async function mainnetRoot() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gyblos-ps1-mn-')));
  const server = await fixture(root);
  const account = join(root, 'account');
  const local = join(account, 'AppData', 'Local');
  await mkdir(local, { recursive: true });
  const log = join(root, 'commands.log');
  const script = await pinned(root, server.sha, server.ollamaUrl);
  const env = (extra: Record<string, string> = {}) =>
    ps1Env(account, local, server.url, server.ollamaUrl, log, extra);
  return {
    root,
    server,
    account,
    home: join(account, '.gyblos'),
    log,
    script,
    env,
    run: (extra: Record<string, string>, ...args: string[]) =>
      ps1(script, env(extra), root, ...args),
    done: async () => {
      server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
