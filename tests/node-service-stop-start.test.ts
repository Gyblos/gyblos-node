import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { SERVICE_ERRORS } from '@gyblos/node-app/constants';

import { scenario } from './support/doctor-fixture';
import { fakeSystem, readySeller, service } from './support/service-cli';

const UNIT = 'gyblos-seller.service';

void test('stop and start keep the installed unit, its limits and its place at boot', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run);
    const installed = await service(run, ['install', '--memory', '3G'], system);
    assert.equal(installed.code, 0, installed.output);
    const path = join(run.root, 'account/.config/systemd/user', UNIT);
    const before = await readFile(path, 'utf8');
    commands.length = 0;
    const stopped = await service(run, ['stop'], system);
    assert.equal(stopped.code, 0, stopped.output);
    assert.equal(stopped.output, `Stopped: ${path}\n`);
    assert.deepEqual(commands, [['systemctl', '--user', 'stop', UNIT]]);
    commands.length = 0;
    const started = await service(run, ['start'], {
      ...system,
      run: async (argv) => {
        commands.push([...argv]);
        return argv.includes('reset-failed') ? 1 : 0;
      },
    });
    assert.equal(started.code, 0, started.output);
    assert.equal(started.output, `Started: ${path}\n`);
    assert.deepEqual(commands, [
      ['systemctl', '--user', 'reset-failed', UNIT],
      ['systemctl', '--user', 'start', UNIT],
    ]);
    assert.equal(await readFile(path, 'utf8'), before);
  }));

void test('stop and start say when there is no service, and a failed command is never a success', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run);
    for (const command of ['stop', 'start']) {
      const missing = await service(run, [command], system);
      assert.equal(missing.code, 1, command);
      assert.match(missing.output, new RegExp(SERVICE_ERRORS.NOT_INSTALLED));
    }
    assert.deepEqual(commands, []);
    assert.equal((await service(run, ['install'], system)).code, 0);
    system.run = async () => 1;
    for (const command of ['stop', 'start']) {
      const failed = await service(run, [command], system);
      assert.equal(failed.code, 1, command);
      assert.match(failed.output, new RegExp(SERVICE_ERRORS.COMMAND_FAILED));
      assert.doesNotMatch(failed.output, /^(?:Stopped|Started):/m);
    }
  }));

void test('stop works on a service of an older release, which start refuses', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run);
    const folder = join(run.root, 'account/.config/systemd/user');
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, UNIT),
      'ExecStart="/opt/node24/bin/node" --import tsx apps/node/src/main.ts\n',
    );
    const started = await service(run, ['start'], system);
    assert.equal(started.code, 1);
    assert.match(started.output, new RegExp(SERVICE_ERRORS.OUTDATED));
    assert.deepEqual(commands, []);
    const stopped = await service(run, ['stop'], system);
    assert.equal(stopped.code, 0, stopped.output);
    assert.deepEqual(commands, [['systemctl', '--user', 'stop', UNIT]]);
  }));

void test('a dry run of stop and start lists the commands and runs none; JSON says what was done', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run);
    assert.equal((await service(run, ['install'], system)).code, 0);
    commands.length = 0;
    for (const command of ['stop', 'start']) {
      const dry = await service(run, [command, '--dry-run'], system);
      assert.equal(dry.code, 0, dry.output);
      assert.match(
        dry.output,
        new RegExp(`^  systemctl --user ${command} ${UNIT}$`, 'm'),
      );
    }
    assert.deepEqual(commands, []);
    const stopped = await service(run, ['stop', '--json'], system);
    assert.equal(JSON.parse(stopped.output).data.stopped, true);
    const started = await service(run, ['start', '--json'], system);
    assert.equal(JSON.parse(started.output).data.started, true);
  }));

void test('macOS stop waits until the agent is gone, and start loads it only when it is not loaded', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run, 'darwin');
    const agents = join(run.root, 'account/Library/LaunchAgents');
    await mkdir(agents, { recursive: true });
    const plist = join(agents, 'com.gyblos.seller.plist');
    await writeFile(plist, '<plist/>');
    const domain = `gui/${system.uid}`;
    const loaded = [true, false];
    system.launchAgentLoaded = async () => loaded.shift() ?? false;
    system.run = async (argv) => {
      commands.push([...argv]);
      return argv[1] === 'bootout' ? 1 : 0;
    };
    const stopped = await service(run, ['stop'], system);
    assert.equal(stopped.code, 0, stopped.output);
    assert.deepEqual(commands, [['launchctl', 'bootout', domain, plist]]);
    assert.deepEqual(loaded, []);
    commands.length = 0;
    const started = await service(run, ['start'], system);
    assert.equal(started.code, 0, started.output);
    assert.deepEqual(commands, [['launchctl', 'bootstrap', domain, plist]]);
    commands.length = 0;
    system.launchAgentLoaded = async () => true;
    const again = await service(run, ['start'], system);
    assert.equal(again.code, 0, again.output);
    assert.deepEqual(commands, []);
    assert.match(again.output, /^Already started: /m);
  }));
