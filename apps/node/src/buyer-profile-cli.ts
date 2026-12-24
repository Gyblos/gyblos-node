import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';

import {
  BUYER_LOGOUT_FLAGS,
  BUYER_COMMANDS as COMMANDS,
} from '@gyblos/buyer/command-constants';
import { BUYER_SETTINGS_MESSAGES } from '@gyblos/buyer/constants';
import {
  DAMAGED_BUYER_ROLE,
  MISSING_BUYER_ROLE,
} from '@gyblos/buyer/doctor-constants';
import {
  buyerSignIn,
  buyerSignOut,
  currentBuyerSession,
  sessionRequest,
} from '@gyblos/buyer/profile-login';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import { BUYER_AUTH_ORIGIN, BUYER_LOGIN_KEYS } from '@gyblos/config/buyer-auth';
import type { HomeEnvironment } from '@gyblos/config/home';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { loadRole } from '@gyblos/node/roles';
import { BUYER_AUTH_ERRORS } from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { roleSaved } from './buyer-home-state';
import {
  CLI_FAILURE_CODES as ERRORS,
  type CliFailureEntry,
} from './cli-constants';
import {
  jsonArguments,
  jsonFailure,
  jsonSuccess,
  stdoutOutput,
} from './cli-json';

type Command =
  typeof COMMANDS.LOGIN | typeof COMMANDS.LOGOUT | typeof COMMANDS.WHOAMI;

async function confirm(account: string) {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    const answer = await terminal.question(
      `Link this buyer profile and existing API keys to GitHub account ${account}? [y/N] `,
    );
    return /^y(es)?$/iu.test(answer.trim());
  } finally {
    terminal.close();
  }
}

export async function profileCommand(
  command: Command,
  argv: readonly string[],
) {
  const { json, args } = jsonArguments(argv);
  const output = stdoutOutput();
  const fail = (entry: CliFailureEntry, message: string) => {
    if (json) return jsonFailure(output, entry, message, 1);
    process.stderr.write(message + '\n');
    return 1;
  };
  const ok = (message: string, data: Record<string, unknown>) => {
    if (json) return jsonSuccess(output, { command, ...data });
    output.stdout(message + '\n');
    return 0;
  };
  const login = command === COMMANDS.LOGIN;
  const logout = command === COMMANDS.LOGOUT;
  const usage = `Usage: gyblos buyer ${command}${logout ? ' [--all]' : ''}${login ? '' : ' [--json]'}`;
  const all = logout && args.length === 1 && args[0] === BUYER_LOGOUT_FLAGS.ALL;
  if (
    (args.length && !all) ||
    (login && (json || !process.stdin.isTTY || !process.stderr.isTTY))
  )
    return fail(
      ERRORS.USAGE,
      usage + (login ? ' (requires an interactive terminal)' : ''),
    );
  const role = await loadRole(P2P_ROLES.BUYER).catch(() => undefined);
  if (role?.role !== P2P_ROLES.BUYER)
    return fail(...(await roleFailure(process.env)));
  const profile = buyerProfile(process.env, role.nodeId, BUYER_LOGIN_KEYS);
  const request = sessionRequest(BUYER_AUTH_ORIGIN, role.nodeId);
  try {
    if (logout) {
      await buyerSignOut(profile, all, request);
      return ok(
        all ? 'Signed out on all devices.' : 'Signed out on this device.',
        { all },
      );
    }
    if (login) {
      if (!BUYER_LOGIN_KEYS.length)
        return fail(
          ERRORS.CONFIG_MISSING,
          'This build has no trusted GitHub sign-in service configured.',
        );
      const accountId = await buyerSignIn(profile, role.nodeId, request, {
        display: (uri, code) =>
          process.stderr.write(`Open ${uri} and enter ${code}.\n`),
        now: Date.now,
        wait: (ms) => delay(ms),
        confirm,
      });
      return ok(`Signed in with GitHub account ${accountId}.`, { accountId });
    }
    const saved = await currentBuyerSession(profile, request);
    if (!saved) return ok('Signed out.', { signedIn: false });
    return ok(`GitHub account ${saved.accountId}`, {
      signedIn: true,
      accountId: saved.accountId,
      expiresAt: saved.expiresAt,
    });
  } catch (error) {
    if (logout)
      return fail(
        ERRORS.REMOTE_FAILED,
        'Sign-out could not be confirmed. Check local status before retrying.',
      );
    return fail(ERRORS.CREDENTIALS_REJECTED, signInFailureMessage(error));
  }
}

async function roleFailure(
  environment: HomeEnvironment,
): Promise<[CliFailureEntry, string]> {
  if (await roleSaved(environment))
    return [ERRORS.CONFIG_INVALID, DAMAGED_BUYER_ROLE];
  const settings = await checkBuyerInit(environment).catch(() => undefined);
  return [
    ERRORS.CONFIG_MISSING,
    settings?.exists
      ? MISSING_BUYER_ROLE
      : BUYER_SETTINGS_MESSAGES.INIT_REQUIRED,
  ];
}

function signInFailureMessage(error: unknown) {
  if (error instanceof Error && error.message === BUYER_AUTH_ERRORS.EXPIRED)
    return 'The code expired before it was approved. Run gyblos buyer login again.';
  if (error instanceof Error && error.message === BUYER_AUTH_ERRORS.DENIED)
    return 'Sign-in was denied on GitHub.';
  return 'Could not verify the session. Run gyblos buyer login with the account linked to this profile.';
}
