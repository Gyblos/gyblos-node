import { constants, open } from 'node:fs/promises';

const READ_ONLY_FILE =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

type StateFile =
  | { kind: 'missing' }
  | { kind: 'unreadable' }
  | { kind: 'read'; text: string; updatedAt: number };

export async function readStateFile(
  path: string,
  maxBytes: number,
): Promise<StateFile> {
  let file;
  try {
    file = await open(path, READ_ONLY_FILE);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' }
      : { kind: 'unreadable' };
  }
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.size > maxBytes) return { kind: 'unreadable' };
    const bytes = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > maxBytes) return { kind: 'unreadable' };
    return {
      kind: 'read',
      text: bytes.subarray(0, bytesRead).toString('utf8'),
      updatedAt: stats.mtimeMs,
    };
  } catch {
    return { kind: 'unreadable' };
  } finally {
    await file.close().catch(() => undefined);
  }
}
