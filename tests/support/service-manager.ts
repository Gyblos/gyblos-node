import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { SERVICE } from '@gyblos/node-app/constants';
import { isMain } from '@gyblos/runtime';

const POLL_MS = 50;
const STOP_MS = 50_000;
const PID_FILE = '.service-manager.pid';
const LOG_FILE = 'service-manager.log';
const STRING = /<string>([^<]*)<\/string>/g;
const home = () => process.env.HOME!;

interface Definition {
  argv: string[];
  directory: string;
  environment: Record<string, string>;
}

const plain = (text: string) =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

function launchd(text: string): Definition {
  const section = (start: string, end: string) =>
    text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start)));
  const strings = (part: string) =>
    [...part.matchAll(STRING)].map((match) => plain(match[1]!));
  const variables = section('<key>EnvironmentVariables</key>', '</dict>');
  const names = [...variables.matchAll(/<key>([^<]*)<\/key>/g)]
    .map((match) => match[1]!)
    .slice(1);
  const values = strings(variables);
  return {
    argv: strings(section('<key>ProgramArguments</key>', '</array>')),
    directory: strings(section('<key>WorkingDirectory</key>', '<key>Env'))[0]!,
    environment: Object.fromEntries(
      names.map((name, index) => [name, values[index]!]),
    ),
  };
}

async function systemd(text: string): Promise<Definition> {
  const values = (name: string) =>
    text
      .split('\n')
      .filter((line) => line.startsWith(`${name}=`))
      .map((line) => line.slice(name.length + 1));
  const pair = (line: string): [string, string] => {
    const at = line.indexOf('=');
    return [line.slice(0, at), line.slice(at + 1)];
  };
  const [program, ...words] = values('ExecStart')[0]!.split('" ');
  const file = await readFile(
    values('EnvironmentFile')[0]!.replace(/^-/, ''),
    'utf8',
  ).catch(() => '');
  return {
    argv: [program!.slice(1), ...words.join(' ').split(' ')],
    directory: values('WorkingDirectory')[0]!,
    environment: Object.fromEntries([
      ...values('Environment').map((value) => pair(value.slice(1, -1))),
      ...file
        .split('\n')
        .filter((line) => line.includes('=') && !line.startsWith('#'))
        .map(pair),
    ]),
  };
}

async function runningPid() {
  const text = await readFile(join(home(), PID_FILE), 'utf8').catch(() => '');
  if (!text) return undefined;
  try {
    process.kill(Number(text), 0);
    return Number(text);
  } catch {
    return undefined;
  }
}

async function start(definition: Definition) {
  if (await runningPid()) throw new Error('already running');
  const log = openSync(join(home(), LOG_FILE), 'a');
  const [program, ...args] = definition.argv;
  const child = spawn(program!, args, {
    cwd: definition.directory,
    env: {
      HOME: home(),
      TMPDIR: process.env.TMPDIR,
      ...definition.environment,
    },
    stdio: ['ignore', log, log],
  });
  closeSync(log);
  await writeFile(join(home(), PID_FILE), String(child.pid));
  child.unref();
}

async function stopService(signal: NodeJS.Signals) {
  const pid = await runningPid();
  if (!pid) return false;
  process.kill(pid, signal);
  const deadline = Date.now() + STOP_MS;
  while (await runningPid()) {
    if (Date.now() > deadline)
      throw new Error('Timed out waiting: the service stops');
    await delay(POLL_MS);
  }
  await rm(join(home(), PID_FILE), { force: true });
  return true;
}

const COMMANDS: Record<string, (path: string) => Promise<boolean>> = {
  async bootstrap(path) {
    await start(launchd(await readFile(path, 'utf8')));
    return true;
  },
  bootout: () => stopService('SIGTERM'),
  async print() {
    if (!(await runningPid())) return false;
    process.stdout.write('\tstate = running\n');
    return true;
  },
  'daemon-reload': async () => true,
  'reset-failed': async () => true,
  'is-active': async () => (await runningPid()) !== undefined,
  async enable() {
    const unit = join(home(), SERVICE.systemdUserDirectory, SERVICE.unit);
    await start(await systemd(await readFile(unit, 'utf8')));
    return true;
  },
  async stop() {
    await stopService('SIGINT');
    return true;
  },
  start: (unit) => COMMANDS.enable!(unit),
  async restart(unit) {
    await stopService('SIGINT');
    return COMMANDS.enable!(unit);
  },
  async disable() {
    await stopService('SIGINT');
    return true;
  },
};

async function main(words: readonly string[]) {
  const [name, ...rest] = words.filter((word) => word !== '--user');
  const command = COMMANDS[name ?? ''];
  if (!command) throw new Error(`unknown service command: ${words.join(' ')}`);
  process.exitCode = (await command(rest.at(-1) ?? '')) ? 0 : 1;
}

if (isMain(import.meta.url, process.argv[1])) await main(process.argv.slice(2));
