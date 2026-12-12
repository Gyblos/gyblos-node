import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

function segmentsOf(relative: string): string[] {
  const parts = relative.split(/[\\/]/);
  if (parts.some((part) => part === '' || part === '.' || part === '..'))
    throw new Error(`${relative} must be a path inside the repository`);
  return parts;
}

export async function realDirectory(
  root: string,
  relative: string,
): Promise<string> {
  let current = root;
  const parts = relative === '' ? [] : segmentsOf(relative);
  for (const part of parts) {
    current = join(current, part);
    if (!(await lstat(current)).isDirectory())
      throw new Error(
        `${relative} must be a real directory, not a symbolic link or a file`,
      );
  }
  return current;
}

export async function realFile(
  root: string,
  relative: string,
): Promise<string> {
  const parts = segmentsOf(relative);
  const directory = await realDirectory(root, parts.slice(0, -1).join('/'));
  const path = join(directory, parts[parts.length - 1] ?? '');
  if (!(await lstat(path)).isFile())
    throw new Error(
      `${relative} must be a regular file, not a symbolic link or a directory`,
    );
  return path;
}
