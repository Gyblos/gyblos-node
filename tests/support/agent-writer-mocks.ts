import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';

export function restoreMocks(context: test.TestContext) {
  context.mock.restoreAll();
  syncBuiltinESMExports();
}

export function editorSavesAfterRead(
  context: test.TestContext,
  path: string,
  note: string,
) {
  const originalRead = promises.readFile;
  let saved = false;
  context.mock.method(
    promises,
    'readFile',
    async (...args: Parameters<typeof originalRead>) => {
      const snapshot = await originalRead(...args);
      if (args[0] === path && !saved) {
        saved = true;
        await promises.appendFile(path, note);
      }
      return snapshot;
    },
  );
  syncBuiltinESMExports();
}

export function asWindows(context: test.TestContext) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  context.after(() => {
    if (platform) Object.defineProperty(process, 'platform', platform);
  });
}
