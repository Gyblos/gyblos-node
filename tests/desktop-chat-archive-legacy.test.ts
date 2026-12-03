import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { desktopChatPaths } from '@gyblos/config/home-desktop';
import {
  CHAT_STORAGE,
  projectChatArchive,
} from '@gyblos/desktop/chat-archive-model';
import { createChatArchiveStorage } from '@gyblos/desktop/chat-archive-storage';
import { MESSAGE_STATE } from '@gyblos/desktop/chat-state';
import { writePrivateFile } from '@gyblos/runtime/private-file';

import { conversation } from './support/chat-archive-fixture';

void test('a legacy PayPal Sandbox archive is refused whole, keeps saving off and stays untouched on disk', async () => {
  const legacy = [
    { paymentMethod: 'paypal-sandbox' },
    { state: MESSAGE_STATE.FAILED, failureReason: 'paypal-prompt-invalid' },
    {
      paymentMethod: 'paypal-sandbox',
      state: MESSAGE_STATE.FAILED,
      failureReason: 'paypal-prompt-too-long',
    },
  ];
  for (const change of legacy) {
    const profile = await mkdtemp(join(tmpdir(), 'gyblos-chat-archive-'));
    try {
      const archive = projectChatArchive(conversation().getSnapshot())!;
      const session = archive.sessions[0]!;
      const messages = session.messages.map((message, index) =>
        index === session.messages.length - 1
          ? { ...message, ...change }
          : message,
      );
      const text = JSON.stringify({
        ...archive,
        sessions: [{ ...session, messages }],
      });
      const paths = desktopChatPaths(profile);
      const seed = createChatArchiveStorage(profile);
      await seed.store.load();
      await seed.close();
      await writePrivateFile(paths.state, text, CHAT_STORAGE.MAX_BYTES);
      const storage = createChatArchiveStorage(profile);
      const loaded = await storage.store.load();
      assert.equal(loaded.available, false);
      assert.equal(loaded.archive, null);
      assert.equal(
        storage.store.save({
          generation: loaded.generation,
          sequence: 1,
          archive: projectChatArchive(conversation().getSnapshot()),
        }).available,
        false,
      );
      await storage.close();
      assert.equal(await readFile(paths.state, 'utf8'), text);
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  }
});
