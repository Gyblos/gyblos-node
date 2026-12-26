import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before } from 'node:test';

import { openPreviewSession } from './preview-render';

export function testPages(width: number) {
  let root = '';
  let session: Awaited<ReturnType<typeof openPreviewSession>>;
  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'gyblos-browser-'));
    session = await openPreviewSession(root, width);
  });
  after(async () => {
    try {
      await session?.close();
    } finally {
      if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  return (url: URL) => session.render(url);
}
