import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS = fileURLToPath(
  new URL('../../../../lab/tools/coding-agents/node_modules/', import.meta.url),
);
const quoted = (path: string) => {
  if (/["\\\n]/.test(path)) throw new Error(`Unsupported path: ${path}`);
  return `"${path}"`;
};
const under = (paths: readonly string[]) =>
  paths
    .filter((path) => existsSync(path))
    .map((path) => `(subpath ${quoted(realpathSync(path))})`)
    .join(' ');

const PRIVATE = [
  homedir(),
  '/Users',
  '/tmp',
  '/private/var/tmp',
  '/var/folders',
  '/Volumes',
  '/usr/local',
  '/opt',
];
const SERVICES = [
  'com.apple.system.opendirectoryd.libinfo',
  'com.apple.system.opendirectoryd.membership',
  'com.apple.system.logger',
  'com.apple.system.notification_center',
  'com.apple.logd',
  'com.apple.diagnosticd',
];

export const realSandbox = (folder: string, ports: readonly number[]) =>
  [
    '(version 1)',
    '(allow default)',
    '(deny network-outbound)',
    ...ports.map(
      (port) => `(allow network-outbound (remote ip "localhost:${port}"))`,
    ),
    '(deny file-write*)',
    `(allow file-write* ${under([folder])} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper"))`,
    `(deny file-read-data ${under(PRIVATE)})`,
    `(allow file-read-data ${under([folder, TOOLS, dirname(dirname(process.execPath))])})`,
    '(deny signal)',
    '(allow signal (target same-sandbox))',
    '(deny mach-priv-task-port)',
    '(deny mach-task-read)',
    '(deny mach-task-inspect)',
    '(deny process-info* (target others))',
    '(deny file-read-data (regex #"^/dev/ttys[0-9]+$"))',
    '(deny job-creation)',
    '(deny appleevent-send)',
    '(deny lsopen)',
    '(deny hid-control)',
    '(deny iokit-open)',
    '(deny mach-register)',
    '(deny mach-lookup)',
    `(allow mach-lookup ${SERVICES.map((name) => `(global-name "${name}")`).join(' ')})`,
  ].join('');
