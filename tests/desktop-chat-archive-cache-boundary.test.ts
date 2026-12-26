import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatArchiveEncoder } from '@gyblos/desktop/chat-archive-client';
import {
  CHAT_STORAGE,
  parseChatArchive,
  projectChatArchive,
  type ArchivedMessage,
  type ChatArchive,
} from '@gyblos/desktop/chat-archive-model';
import { ChatArchiveStore } from '@gyblos/desktop/chat-archive-store';
import type { ChatController } from '@gyblos/desktop/chat-controller';

import {
  archiveSave,
  conversation,
  files,
  model,
} from './support/chat-archive-fixture';

function saveEncoded(
  store: ChatArchiveStore,
  encoder: ChatArchiveEncoder,
  chat: ChatController,
  generation: number,
  sequence: number,
) {
  const encoded = encoder.encode(chat.getSnapshot(), generation, sequence);
  assert.ok(encoded);
  assert.equal(encoded.changed, true);
  assert.equal(store.save(encoded.request).available, true);
  return encoded;
}

function bulkMessage(index: number, text: string): ArchivedMessage {
  return {
    id: `bulk-${index}`,
    role: 'user',
    state: 'complete',
    text,
    model,
    tools: [],
    paymentMethod: 'usdc',
    sentAt: 123,
  };
}
function byteCapArchive(extra = 0): ChatArchive {
  const count = 17;
  const shell: ChatArchive = {
    version: CHAT_STORAGE.VERSION,
    activeId: 'bulk',
    sessions: [
      {
        id: 'bulk',
        title: 'Bulk',
        draft: '',
        messages: Array.from({ length: count }, (_value, index) =>
          bulkMessage(index, ''),
        ),
      },
    ],
  };
  const filler =
    CHAT_STORAGE.MAX_BYTES - Buffer.byteLength(JSON.stringify(shell));
  const base = Math.floor(filler / count);
  const remainder = filler % count;
  assert.ok(base + 1 <= CHAT_STORAGE.MAX_TEXT_CHARACTERS);
  return {
    ...shell,
    sessions: [
      {
        ...shell.sessions[0]!,
        messages: Array.from({ length: count }, (_value, index) =>
          bulkMessage(
            index,
            'x'.repeat(base + (index < remainder ? 1 : 0) + extra),
          ),
        ),
      },
    ],
  };
}

void test('an unknown cached reference is rejected without replacing the durable archive', async () => {
  const io = files();
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  const encoder = new ChatArchiveEncoder();
  const chat = conversation();
  saveEncoded(store, encoder, chat, loaded.generation, 1);
  await store.settled();
  const durable = await io.read();
  chat.setDraft('Reference boundary draft');
  const encoded = encoder.encode(chat.getSnapshot(), loaded.generation, 2);
  assert.ok(encoded);
  const corrupted = structuredClone(encoded.request);
  corrupted.archive.sessions[0] = { cacheKey: 'missing-reference' };
  assert.equal(store.save(corrupted).available, false);
  await store.settled();
  assert.equal(await io.read(), durable);
  await store.close();
});

void test('a redefined cached key is rejected without replacing the durable archive', async () => {
  const io = files();
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  const encoder = new ChatArchiveEncoder();
  const chat = conversation();
  const first = saveEncoded(store, encoder, chat, loaded.generation, 1);
  await store.settled();
  const durable = await io.read();
  chat.setDraft('Redefinition boundary draft');
  const encoded = encoder.encode(chat.getSnapshot(), loaded.generation, 2);
  assert.ok(encoded);
  const corrupted = structuredClone(encoded.request);
  const session = corrupted.archive.sessions[0];
  assert.ok(session && 'value' in session);
  session.cacheKey = first.request.archive.sessions[0]!.cacheKey;
  assert.equal(store.save(corrupted).available, false);
  await store.settled();
  assert.equal(await io.read(), durable);
  await store.close();
});

void test('a new generation resets cached references and rejects the old generation', async () => {
  const archive = projectChatArchive(conversation().getSnapshot());
  assert.ok(archive);
  const io = files();
  const store = new ChatArchiveStore(io);
  const first = await store.load();
  assert.equal(
    store.save(archiveSave(first.generation, 1, archive)).available,
    true,
  );
  await store.settled();
  const second = await store.load();
  assert.equal(
    store.save(archiveSave(second.generation, 1, archive)).available,
    true,
  );
  assert.equal(
    store.save(archiveSave(first.generation, 2, archive)).available,
    false,
  );
  await store.settled();
  assert.equal(await io.read(), JSON.stringify(archive));
  await store.close();
});

void test('compressed saves enforce the exact archive byte cap', async () => {
  const archive = byteCapArchive();
  assert.equal(
    Buffer.byteLength(JSON.stringify(archive)),
    CHAT_STORAGE.MAX_BYTES,
  );
  assert.ok(parseChatArchive(archive));
  const io = files();
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  assert.equal(
    store.save(archiveSave(loaded.generation, 1, archive)).available,
    true,
  );
  await store.settled();
  assert.equal(await io.read(), JSON.stringify(archive));
  const oversized = byteCapArchive(1);
  assert.equal(parseChatArchive(oversized), null);
  assert.equal(
    store.save(archiveSave(loaded.generation, 2, oversized)).available,
    false,
  );
  await store.settled();
  assert.equal(await io.read(), JSON.stringify(archive));
  await store.close();
});
