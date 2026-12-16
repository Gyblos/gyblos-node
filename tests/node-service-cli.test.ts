// `gyblos seller service`: the user unit and launch agent it renders (limits, SIGINT stop, start limit,
// secrets only through a strict private environment file), the offline doctor gate with the service's own
// environment, and install/uninstall as a non-root account against a fake operating system.
import assert from 'node:assert/strict';
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { DIAGNOSTICS } from '@gyblos/config';
import { runCli } from '@gyblos/node-app/cli';
import {
  SERVICE_ERRORS,
  SERVICE_KINDS,
  type ServiceErrorCode,
} from '@gyblos/node-app/constants';
import {
  DEFAULT_MEMORY_MAX,
  memoryBytes,
  ServiceError,
  servicePlan,
  type ServiceInput,
} from '@gyblos/node-app/service';
import { parseEnvironmentFile } from '@gyblos/node-app/service-environment';
import { legacyService } from '@gyblos/node-app/status-system';

import { freeToml, scenario, withOllama } from './support/doctor-fixture';
import {
  fakeSystem,
  readySeller,
  RELAY_SECRET,
  service,
} from './support/service-cli';

const INPUT: ServiceInput = {
  kind: SERVICE_KINDS.SYSTEMD_USER,
  nodePath: '/opt/node24/bin/node',
  repository: '/srv/gyblos node',
  home: '/srv/gyblos-home',
  config: '/srv/gyblos-home/config.toml',
  environmentFile: '/srv/gyblos-home/seller.env',
  logFile: '/srv/gyblos-home/service.log',
  accountHome: '/home/gyblos',
  uid: 1001,
  memoryMax: DEFAULT_MEMORY_MAX,
  cpuQuota: '100%',
};

void test('a user unit runs the seller with limits, SIGINT, a start limit and the private environment file', () => {
  const plan = servicePlan(INPUT);
  assert.equal(
    plan.path,
    '/home/gyblos/.config/systemd/user/gyblos-seller.service',
  );
  const lines = plan.contents.split('\n');
  for (const line of [
    'WorkingDirectory=/srv/gyblos node',
    'EnvironmentFile=-/srv/gyblos-home/seller.env',
    'Environment="GYBLOS_HOME=/srv/gyblos-home"',
    'Environment="GYBLOS_CONFIG=/srv/gyblos-home/config.toml"',
    'ExecStart="/opt/node24/bin/node" --import tsx apps/node/src/bin.ts seller start',
    'KillSignal=SIGINT',
    'TimeoutStopSec=120',
    'Restart=on-failure',
    'StartLimitBurst=5',
    'StartLimitIntervalSec=600',
    'CPUQuota=100%',
    'MemoryMax=2048M',
    'UMask=0077',
    'WantedBy=default.target',
  ])
    assert.ok(lines.includes(line), line);
  assert.doesNotMatch(plan.contents, /^User=/m);
  assert.deepEqual(plan.enable, [
    ['systemctl', '--user', 'daemon-reload'],
    ['systemctl', '--user', 'enable', '--now', 'gyblos-seller.service'],
  ]);
  assert.match(plan.notes.join(' '), /enable-linger/);
});

void test('the default memory limit is the minimum the startup headroom check needs', () => {
  assert.equal(
    memoryBytes(DEFAULT_MEMORY_MAX),
    DIAGNOSTICS.minimumCgroupHeadroomBytes + 512 * 1024 * 1024,
  );
});

void test('a launch agent passes paths as arguments, escapes XML, keeps a private umask and bootstraps in the GUI domain', () => {
  const plan = servicePlan({
    ...INPUT,
    kind: SERVICE_KINDS.LAUNCHD,
    repository: '/Users/a&b/gyblos',
  });
  assert.equal(
    plan.path,
    '/home/gyblos/Library/LaunchAgents/com.gyblos.seller.plist',
  );
  assert.match(plan.contents, /<string>\/Users\/a&amp;b\/gyblos<\/string>/);
  assert.match(
    plan.contents,
    /<string>\/srv\/gyblos-home\/seller\.env<\/string>\s*<string>\/opt\/node24\/bin\/node<\/string>/,
  );
  assert.match(plan.contents, /<key>Umask<\/key>\s*<integer>63<\/integer>/);
  assert.deepEqual(plan.enable, [
    ['launchctl', 'bootstrap', 'gui/1001', plan.path],
  ]);
});

void test('unsafe paths, too little memory and bad CPU are refused', () => {
  const refused = (change: Partial<ServiceInput>, code: ServiceErrorCode) =>
    assert.throws(
      () => servicePlan({ ...INPUT, ...change }),
      (error) => error instanceof ServiceError && error.code === code,
    );
  for (const path of ['relative/node', '/a"b', '/a$b', '/a%b', '/a\nb'])
    refused({ nodePath: path }, SERVICE_ERRORS.UNSAFE_PATH);
  refused({ memoryMax: '2047M' }, SERVICE_ERRORS.MEMORY_TOO_LOW);
  refused({ memoryMax: '2 GB' }, SERVICE_ERRORS.MEMORY_INVALID);
  refused({ cpuQuota: '1.5' }, SERVICE_ERRORS.CPU_INVALID);
  assert.doesNotThrow(() => servicePlan({ ...INPUT, memoryMax: '3G' }));
});

void test('the environment file accepts only lines systemd and sh read alike, and no reserved names', () => {
  assert.deepEqual(
    parseEnvironmentFile(
      '# relay\nGYBLOS_RELAY_TOKEN=abc.DEF-123_x/y+z=\n\nUPSTREAM_API_KEY=sk-1\n',
    ),
    { GYBLOS_RELAY_TOKEN: 'abc.DEF-123_x/y+z=', UPSTREAM_API_KEY: 'sk-1' },
  );
  const refused = (text: string, code: ServiceErrorCode) =>
    assert.throws(
      () => parseEnvironmentFile(text),
      (error) => error instanceof ServiceError && error.code === code,
      text,
    );
  for (const text of [
    'not a pair',
    'K=a b',
    'K= v',
    'K="quoted"',
    "K='quoted'",
    'K=$(cmd)',
    'K=`cmd`',
    'K=a\\b',
    'K=tok # note',
    'K=v\r',
    'K=~/x',
    'K=a;b',
    'export K=v',
    'K=',
    '# comment \\\nK=v',
    '# comment\rK=v',
  ])
    refused(text, SERVICE_ERRORS.ENVIRONMENT_INVALID);
  for (const name of [
    'GYBLOS_HOME',
    'GYBLOS_CONFIG',
    'PATH',
    'HOME',
    'NODE_OPTIONS',
    'LD_PRELOAD',
    'DYLD_INSERT_LIBRARIES',
    'UID',
    'IFS',
    'BASH_ENV',
    'TSX_TSCONFIG_PATH',
  ])
    refused(`${name}=x`, SERVICE_ERRORS.ENVIRONMENT_RESERVED);
});

void test('install refuses when the service environment would fail doctor, writing and running nothing', () =>
  scenario({ free: true }, async (run) => {
    await withOllama(run);
    await writeFile(join(run.root, 'config.toml'), freeToml(run));
    // seller.env holds a malformed relay token: the service would fail doctor with it, even though the
    // shell's own environment is fine.
    const environment = join(run.home, 'seller.env');
    await writeFile(environment, 'GYBLOS_RELAY_TOKEN=short\n', { mode: 0o600 });
    const { system, commands } = fakeSystem(run);
    const result = await service(run, ['install'], system, {
      GYBLOS_RELAY_TOKEN: RELAY_SECRET,
    });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /SERVICE_DOCTOR_NOT_READY/);
    assert.deepEqual(commands, []);
    await assert.rejects(stat(join(run.root, 'account/.config/systemd/user')));
  }));

void test('install refuses an environment file readable by others, a symlinked one, or one setting GYBLOS_CONFIG', () =>
  scenario({ free: true }, async (run) => {
    const environment = await readySeller(run);
    const { system, commands } = fakeSystem(run);
    const attempt = async (code: ServiceErrorCode) => {
      const result = await service(run, ['install'], system);
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, new RegExp(code));
    };
    await chmod(environment, 0o644);
    await attempt(SERVICE_ERRORS.ENVIRONMENT_UNREADABLE);
    await chmod(environment, 0o600);
    const real = join(run.root, 'elsewhere.env');
    await rename(environment, real);
    await symlink(real, environment);
    await attempt(SERVICE_ERRORS.ENVIRONMENT_UNREADABLE);
    await rm(environment);
    await writeFile(
      environment,
      `GYBLOS_RELAY_TOKEN=${RELAY_SECRET}\nGYBLOS_CONFIG=/elsewhere.toml\n`,
      { mode: 0o600 },
    );
    await attempt(SERVICE_ERRORS.ENVIRONMENT_RESERVED);
    assert.deepEqual(commands, []);
  }));

void test('a dry run prints the unit and commands and changes nothing', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run);
    const result = await service(run, ['install', '--dry-run'], system);
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /Result: READY/);
    assert.match(result.output, /^MemoryMax=2048M$/m);
    assert.match(result.output, /systemctl --user enable --now/);
    assert.deepEqual(commands, []);
    await assert.rejects(stat(join(run.root, 'account')));
  }));

void test('a JSON dry run lists its files, none on macOS and Linux, and changes nothing', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run);
    const result = await service(
      run,
      ['install', '--dry-run', '--json'],
      system,
    );
    assert.equal(result.code, 0, result.output);
    const document = JSON.parse(result.output) as {
      data: { files?: unknown };
    };
    assert.deepEqual(document.data.files, []);
    assert.deepEqual(commands, []);
  }));

void test('install writes the user unit once and enables it; uninstall stops and removes it', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run);
    const installed = await service(run, ['install', '--memory', '3G'], system);
    assert.equal(installed.code, 0, installed.output);
    const path = join(
      run.root,
      'account/.config/systemd/user/gyblos-seller.service',
    );
    const unit = await readFile(path, 'utf8');
    assert.match(unit, /^MemoryMax=3G$/m);
    assert.match(
      unit,
      new RegExp(`^Environment="GYBLOS_HOME=${run.home}"$`, 'm'),
    );
    assert.equal(unit.includes(RELAY_SECRET), false);
    assert.equal((await stat(path)).mode & 0o777, 0o644);
    assert.deepEqual(commands, [
      ['systemctl', '--user', 'daemon-reload'],
      ['systemctl', '--user', 'enable', '--now', 'gyblos-seller.service'],
    ]);
    const again = await service(run, ['install'], system);
    assert.equal(again.code, 1);
    assert.match(again.output, /SERVICE_ALREADY_INSTALLED/);
    commands.length = 0;
    const removed = await service(run, ['uninstall'], system);
    assert.equal(removed.code, 0, removed.output);
    assert.deepEqual(commands, [
      ['systemctl', '--user', 'disable', '--now', 'gyblos-seller.service'],
      ['systemctl', '--user', 'daemon-reload'],
    ]);
    await assert.rejects(stat(path));
  }));

void test('uninstalling a legacy unit and installing again moves the service to the current entry', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run);
    const path = join(
      run.root,
      'account/.config/systemd/user/gyblos-seller.service',
    );
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(
      path,
      'ExecStart="/opt/node24/bin/node" --import tsx apps/node/src/main.ts\n',
    );
    assert.equal(await legacyService(system), true);
    const removed = await service(run, ['uninstall'], system);
    assert.equal(removed.code, 0, removed.output);
    await assert.rejects(stat(path));
    const installed = await service(run, ['install', '--memory', '3G'], system);
    assert.equal(installed.code, 0, installed.output);
    const unit = await readFile(path, 'utf8');
    assert.match(unit, /^MemoryMax=3G$/m);
    assert.ok(unit.includes('apps/node/src/bin.ts seller start'));
    assert.equal(unit.includes('apps/node/src/main.ts'), false);
    assert.deepEqual(commands, [
      ['systemctl', '--user', 'disable', '--now', 'gyblos-seller.service'],
      ['systemctl', '--user', 'daemon-reload'],
      ['systemctl', '--user', 'daemon-reload'],
      ['systemctl', '--user', 'enable', '--now', 'gyblos-seller.service'],
    ]);
    assert.equal(await legacyService(system), false);
    commands.length = 0;
    const restarted = await service(run, ['restart'], system);
    assert.equal(restarted.code, 0, restarted.output);
    assert.deepEqual(commands, [
      ['systemctl', '--user', 'restart', 'gyblos-seller.service'],
    ]);
  }));

void test('root and unsupported platforms are refused; uninstall needs no options and ignores bad ones', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const root = fakeSystem(run);
    root.system.uid = 0;
    for (const command of ['install', 'uninstall']) {
      const result = await service(run, [command], root.system);
      assert.equal(result.code, 1);
      assert.match(result.output, /SERVICE_ROOT_REFUSED/);
    }
    const windows = fakeSystem(run, 'win32');
    const unsupported = await service(run, ['install'], windows.system);
    assert.equal(unsupported.code, 1);
    assert.match(unsupported.output, /SERVICE_PLATFORM_UNSUPPORTED/);
    const { system } = fakeSystem(run);
    const removed = await service(
      run,
      ['uninstall', '--memory', 'lots', '--cpu', 'x'],
      system,
    );
    assert.equal(removed.code, 0, removed.output);
    assert.match(removed.output, /Not installed/);
    assert.equal(root.commands.length + windows.commands.length, 0);
  }));

void test('seller.env on Windows: a byte order mark and CRLF lines are read, names are reserved whatever their case', () => {
  assert.deepEqual(
    parseEnvironmentFile(
      '# relay\r\nGYBLOS_RELAY_TOKEN=abc\r\n\r\nOPENAI_API_KEY=k1\r\n',
      true,
    ),
    { GYBLOS_RELAY_TOKEN: 'abc', OPENAI_API_KEY: 'k1' },
  );
  for (const line of [
    'Path=C:/x',
    'gyblos_home=x',
    'node_options=--x',
    'SystemRoot=x',
    'PSModulePath=x',
  ])
    assert.throws(
      () => parseEnvironmentFile(`${line}\r\n`, true),
      (error: unknown) =>
        error instanceof ServiceError &&
        error.code === SERVICE_ERRORS.ENVIRONMENT_RESERVED,
      line,
    );
  assert.throws(() => parseEnvironmentFile('A=b\r\n', false));
  assert.deepEqual(parseEnvironmentFile('Path=x\n', false), { Path: 'x' });
});

void test('a packaged Windows seller has no service: every service command is unsupported and writes no task', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const packaged = fakeSystem(run, 'win32');
    packaged.system.launcher = '/opt/gyblos/app/current/bin/gyblos';
    for (const command of ['install', 'uninstall', 'restart']) {
      const result = await service(run, [command], packaged.system);
      assert.equal(result.code, 1, command);
      assert.match(result.output, /SERVICE_PLATFORM_UNSUPPORTED/);
      assert.match(result.output, /npm install -g gyblos/);
      assert.match(result.output, /gyblos seller start/);
    }
    assert.deepEqual(packaged.commands, []);
  }));

void test('service flags are refused outside `seller service`', async () => {
  let output = '';
  const code = await runCli(['doctor', '--memory', '3G'], {
    env: {},
    stdout: () => undefined,
    stderr: (text) => {
      output += text;
    },
  });
  assert.equal(code, 1);
  assert.match(output, /Usage:/);
});
