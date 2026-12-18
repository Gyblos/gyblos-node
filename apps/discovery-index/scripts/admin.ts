// --dry-run prints compiled SQL without executing a remote command.
import { isMain } from '@gyblos/runtime';

import {
  REGISTRATION,
  REGISTRATION_STATUS,
  type RegistrationStatus,
} from '../src/constants';
import { setRegistrationStatusQuery } from '../src/registration-queries';
import { compileSql, runForNetwork, wranglerD1 } from './wrangler-d1';

export interface AdminIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  // Runs the SQL against the remote D1; tests and --dry-run replace it.
  execute: (sql: string) => void;
}

function setStatus(
  args: readonly string[],
  output: AdminIo,
  status: RegistrationStatus,
) {
  const [nodeId, ...rest] = args;
  const command =
    status === REGISTRATION_STATUS.REVOKED ? 'index:revoke' : 'index:restore';
  if (rest.length || !nodeId || !REGISTRATION.nodeId.test(nodeId)) {
    output.stderr(`usage: pnpm ${command} <NodeId (64 lowercase hex)>\n`);
    return 1;
  }
  output.execute(
    compileSql((database) =>
      setRegistrationStatusQuery(database, nodeId, status),
    ),
  );
  output.stdout(
    status === REGISTRATION_STATUS.REVOKED
      ? `Revoked ${nodeId}: its publishes and registrations are refused until \`pnpm index:restore\`.\n`
      : `Restored ${nodeId}: it may publish again (no effect if it was never registered).\n`,
  );
  return 0;
}

export function runAdmin(argv: readonly string[], output: AdminIo) {
  const [command, ...args] = argv;
  if (command === 'revoke')
    return setStatus(args, output, REGISTRATION_STATUS.REVOKED);
  if (command === 'restore')
    return setStatus(args, output, REGISTRATION_STATUS.ACTIVE);
  output.stderr(
    'usage: pnpm index:revoke <NodeId> | pnpm index:restore <NodeId>\n',
  );
  return 1;
}

if (isMain(import.meta.url, process.argv[1]))
  process.exitCode = runForNetwork(
    process.argv.slice(2),
    (text) => process.stderr.write(text),
    (argv, network) => {
      const dryRun = argv.includes('--dry-run');
      return runAdmin(
        argv.filter((arg) => arg !== '--dry-run'),
        {
          stdout: (text) => process.stdout.write(text),
          stderr: (text) => process.stderr.write(text),
          execute: dryRun
            ? (sql) => process.stdout.write(`${sql}\n`)
            : (sql) => {
                wranglerD1(sql, { target: '--remote', json: false, network });
              },
        },
      );
    },
  );
