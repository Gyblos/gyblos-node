import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';

export const ENDPOINT = {
  origin: 'http://127.0.0.1:4031',
  models: [{ id: 'qwen3-0.6b', maxOutputTokens: 10 }],
};
export const OTHER_ENDPOINT = {
  ...ENDPOINT,
  models: [{ id: 'qwen3-0.6b', maxOutputTokens: 20 }],
};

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

export function asPlatform(context: test.TestContext, value: NodeJS.Platform) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value });
  context.after(() => {
    if (platform) Object.defineProperty(process, 'platform', platform);
  });
}

export function asWindows(context: test.TestContext) {
  asPlatform(context, 'win32');
}
