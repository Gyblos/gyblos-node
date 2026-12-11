import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

export async function realDirectory(
  root: string,
  relative: string,
): Promise<string> {
  let current = root;
  for (const part of relative.split('/')) {
    current = join(current, part);
    if (!(await lstat(current)).isDirectory())
      throw new Error(
        `${relative} must be a real directory, not a symbolic link or a file`,
      );
  }
  return current;
}
