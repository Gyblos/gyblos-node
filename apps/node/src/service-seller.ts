import { doctor } from './cli-doctor';
import type { ServiceProfile } from './cli-service';
import {
  SELLER_SERVICE,
  SERVICE_ERRORS,
  type ServiceErrorCode,
} from './constants';
import { DEFAULT_MEMORY_MAX } from './service';

const HINTS: Readonly<Record<ServiceErrorCode, string>> = {
  [SERVICE_ERRORS.UNSAFE_PATH]:
    'paths must be absolute, without quotes, backslashes, `%`, `$` or control characters',
  [SERVICE_ERRORS.MEMORY_INVALID]: '--memory takes a size such as 3G or 3072M',
  [SERVICE_ERRORS.MEMORY_TOO_LOW]: `--memory must be at least ${DEFAULT_MEMORY_MAX}: startup needs its memory headroom above the seller itself`,
  [SERVICE_ERRORS.CPU_INVALID]: '--cpu takes a percentage such as 100%',
  [SERVICE_ERRORS.PLATFORM_UNSUPPORTED]:
    'services are supported on Linux (systemd), macOS (launchd) and, for the packaged release, Windows (a scheduled task)',
  [SERVICE_ERRORS.ROOT_REFUSED]:
    'install as the account that owns the seller home and keys (for example `sudo -iu <account>`), never as root',
  [SERVICE_ERRORS.ENVIRONMENT_UNREADABLE]:
    'the environment file must be a regular file you own, mode 0600 (chmod 600), not a symlink',
  [SERVICE_ERRORS.ENVIRONMENT_INVALID]:
    'each line must be NAME=value: no spaces, quotes, `$`, backticks, backslashes, `#`, `~` or shell operators in the value',
  [SERVICE_ERRORS.ENVIRONMENT_RESERVED]:
    'the environment file may not set GYBLOS_HOME, GYBLOS_CONFIG, GYBLOS_CONTAINER, GYBLOS_PACKAGED, GYBLOS_LAUNCHER, PATH, HOME, shell variables (UID, IFS, BASH*, …) or NODE_*/LD_*/DYLD_*/TSX_*/OPENSSL_* variables',
  [SERVICE_ERRORS.ALREADY_INSTALLED]:
    'run `gyblos seller service uninstall` first',
  [SERVICE_ERRORS.RESTART_INCOMPLETE]:
    'the seller stopped but did not end in time to start again; run the command above, or `gyblos seller service restart` again',
  [SERVICE_ERRORS.NOT_INSTALLED]:
    'Not installed: no background service to restart; restart `gyblos seller start` yourself, or run `gyblos seller service install`',
  [SERVICE_ERRORS.DOCTOR_NOT_READY]:
    'the service sees only the environment file, GYBLOS_HOME and GYBLOS_CONFIG; fix the failures above',
  [SERVICE_ERRORS.EPHEMERAL_INSTALL]:
    'this gyblos runs from a temporary cache (npx, pnpm dlx, bunx) the service could not rely on: install it with `npm install -g gyblos`, then run `gyblos seller service install`',
  [SERVICE_ERRORS.COMMAND_FAILED]:
    'see the error above; `gyblos seller service uninstall` removes the unit',
  [SERVICE_ERRORS.OUTDATED]:
    'this service still starts the seller with the removed `gyblos start`, or its definition cannot be read: reinstall it with `gyblos seller service uninstall`, then `gyblos seller service install`',
};

export const SELLER_SERVICE_PROFILE: ServiceProfile = {
  role: SELLER_SERVICE,
  hints: HINTS,
  ready: (environment, output) =>
    doctor(
      {
        env: environment,
        cwd: output.cwd,
        probes: output.doctor,
        online: false,
      },
      output,
    ),
};
