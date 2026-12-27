import filesystem, {
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';

async function saved(directory: string) {
  const files = new Map<string, string>();
  for (const entry of await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  }))
    if (entry.isFile() && entry.name.endsWith('.json')) {
      const path = join(entry.parentPath, entry.name);
      files.set(path, await readFile(path, 'utf8'));
    }
  return files;
}

export async function everyWrite(
  t: TestContext,
  directory: string,
  run: () => Promise<unknown>,
) {
  const moments: Map<string, string>[] = [];
  const { rename } = filesystem;
  const mocked = t.mock.method(
    filesystem,
    'rename',
    async (...args: Parameters<typeof rename>) => {
      if (String(args[1]).startsWith(directory))
        moments.push(await saved(directory));
      return rename(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    await run();
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
  moments.push(await saved(directory));
  return moments.map((files) => async () => {
    await rm(directory, { recursive: true });
    for (const [path, text] of files) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, text, { mode: 0o600 });
    }
  });
}
