import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before } from 'node:test';

import { openPreviewSession } from './preview-render';

export function testPages(width: number, reduceMotion = false) {
  let root = '';
  let generation = 0;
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
    session ??= openPreviewSession(
      join(root, String(++generation)),
      width,
      reduceMotion,
    );
    const active = session;
    let browser: Awaited<typeof active> | undefined;
    try {
      browser = await active;
      return await browser.render(url);
    } catch (cause) {
      if (session !== active) throw cause;
      session = undefined;
      try {
        await browser?.close();
      } catch {
        throw new AggregateError(
          [cause, new Error('Preview browser cleanup failed')],
          'Preview visit failed',
          { cause },
        );
      }
      throw cause;
    }
  };
}
