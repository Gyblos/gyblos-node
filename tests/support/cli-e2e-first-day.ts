import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FILE_MODES, LOCALHOST } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { createMemorySellerProfileStore } from '@gyblos/discovery-index/profile-store';
import { createMemoryRegistrationStore } from '@gyblos/discovery-index/registration-store';
import { identityRegistry } from '@gyblos/identity/registry';
import { readRegistryIdentity } from '@gyblos/identity/resolution';
import { createIdentityResolutionRpc } from '@gyblos/identity/resolution-rpc';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E_ENV } from './cli-e2e-constants';
import { cliE2eHost } from './cli-e2e-host';
import { cliE2eOutcome, cliE2eProcess } from './cli-e2e-process';
import { cliE2eRegistrationChain } from './cli-e2e-registration';
import { cliE2eRole } from './cli-e2e-setup';
import { cliE2eUntil } from './cli-e2e-wait';

const HOME = '.gyblos';

export async function cliE2eFirstDay(
  extra: Readonly<Record<string, string>> = {},
) {
  const registry = identityRegistry(solanaChain(SOLANA_NETWORKS.MAINNET));
  const registration = await cliE2eRegistrationChain(registry);
  const reader = createIdentityResolutionRpc(registration.indexUrl);
  const host = await cliE2eHost(extra, undefined, {
    registeredMayPublish: true,
    registrations: createMemoryRegistrationStore(),
    profiles: createMemorySellerProfileStore(),
    registry: {
      lookup: (nodeId) => readRegistryIdentity(reader, nodeId, { registry }),
    },
  });
  const account = await createAcceptanceWorkspace();
  const home = { GYBLOS_HOME: join(account.root, HOME) };
  const configPath = join(home.GYBLOS_HOME, 'config.toml');
  const addresses = join(account.root, 'addresses.jsonl');
  const programs = join(account.root, 'programs');
  const temporary = join(account.root, 'tmp');
  for (const folder of [programs, temporary]) await mkdir(folder);
  const program = async (
    name: string,
    entry: string,
    exported: Readonly<Record<string, string>> = {},
  ) => {
    const path = join(programs, name);
    const script = [
      '#!/bin/sh',
      ...Object.entries(exported).map(
        ([key, value]) => `export ${key}='${value}'`,
      ),
      `exec '${process.execPath}' --import '${import.meta.resolve('tsx')}' '${fileURLToPath(new URL(entry, import.meta.url))}' "$@"`,
      '',
    ];
    await writeFile(path, script.join('\n'), {
      mode: FILE_MODES.privateDirectory,
    });
    return path;
  };
  for (const manager of ['systemctl', 'launchctl'])
    await program(manager, './service-manager.ts');
  const launcher = await program('gyblos', './cli-e2e-child.ts', {
    GYBLOS_PACKAGED: '1',
    GYBLOS_LAUNCHER: join(programs, 'gyblos'),
    GYBLOS_DISCOVERY_URL: host.index.baseUrl,
    GYBLOS_IROH_BIND: `${LOCALHOST}:0`,
    [CLI_E2E_ENV.addresses]: addresses,
    ...host.child,
    ...extra,
  });
  const env = {
    HOME: account.root,
    PATH: programs,
    TMPDIR: temporary,
  };
  const run = async (
    args: readonly string[],
    use: {
      answers?: readonly string[];
      env?: Readonly<Record<string, string>>;
    } = {},
  ) => {
    const started = cliE2eProcess(launcher, args, {
      cwd: account.root,
      env: {
        ...env,
        ...(use.answers ? { [CLI_E2E_ENV.terminal]: '1' } : {}),
        ...use.env,
      },
      answers: use.answers ?? [],
    });
    return cliE2eOutcome(started);
  };
  const bound = async () =>
    (await readFile(addresses, 'utf8').catch(() => ''))
      .split('\n')
      .slice(0, -1);
  const role = async () => {
    const saved = await cliE2eRole(home, P2P_ROLES.SELLER);
    assert.ok(saved.role === P2P_ROLES.SELLER && saved.facilitator);
    return { ...saved, facilitator: saved.facilitator };
  };
  const serviceLog = () =>
    readFile(join(account.root, 'service-manager.log'), 'utf8').catch(() => '');
  const serving = async (args: readonly string[]) => {
    const before = (await bound()).length;
    const done = await run(args);
    assert.equal(done.code, 0, done.stdout + done.stderr);
    const status = await cliE2eUntil(
      async () => {
        if ((await bound()).length === before) return undefined;
        const shown = await run(['seller', 'status']);
        return shown.code === 0 ? shown.stdout : undefined;
      },
      () => undefined,
      `the seller runs after ${args.join(' ')}`,
    ).catch(async (error: unknown) =>
      assert.fail(`${String(error)}\n${await serviceLog()}`),
    );
    const direct: unknown = JSON.parse((await bound()).at(-1)!);
    assert.ok(Array.isArray(direct));
    await host.relay.add((await role()).nodeId, direct.map(String));
    return status;
  };
  const service = { run, serving };
  return {
    host,
    registration,
    home: home.GYBLOS_HOME,
    configPath,
    role,
    run,
    async edit(from: string | RegExp, to: string) {
      const text = await readFile(configPath, 'utf8');
      const edited = text.replace(from, () => to);
      assert.notEqual(edited, text, `settings without ${String(from)}`);
      await writeFile(configPath, edited);
    },
    install: () => service.serving(['seller', 'service', 'install']),
    restart: () => service.serving(['seller', 'service', 'restart']),
    stop: () => service.run(['seller', 'service', 'stop']),
    start: () => service.serving(['seller', 'service', 'start']),
    async close() {
      try {
        await service.run(['seller', 'service', 'uninstall']);
      } finally {
        for (const close of [host.close, registration.close, account.close])
          await close();
      }
    },
  };
}
export type CliE2eFirstDay = Awaited<ReturnType<typeof cliE2eFirstDay>>;
