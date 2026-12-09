import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function runShellLine(line: string) {
  const { stdout } =
    process.platform === 'win32'
      ? await run(
          join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'),
          ['/d', '/s', '/c', `"${line}"`],
          { windowsVerbatimArguments: true, encoding: 'utf8' },
        )
      : await run('/bin/sh', ['-c', line], { encoding: 'utf8' });
  return stdout;
}
