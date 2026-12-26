import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before } from 'node:test';

import { openPreviewSession } from './preview-render';

export function testPages(width: number, reduceMotion = false) {
  let root = '';
  let session: ReturnType<typeof openPreviewSession> | undefined;
  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'gyblos-browser-'));
  });
  after(async () => {
    try {
      await (await session)?.close();
    } finally {
      if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  return async (url: URL) => {
    session ??= openPreviewSession(root, width, reduceMotion).catch(
      (error: unknown) => {
        session = undefined;
        throw error;
      },
    );
    return (await session).render(url);
  };
}
