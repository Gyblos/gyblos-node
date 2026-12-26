import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatArchiveEncoder } from '@gyblos/desktop/chat-archive-client';
import {
  projectChatArchive,
  type ChatArchive,
} from '@gyblos/desktop/chat-archive-model';
import { ChatArchiveStore } from '@gyblos/desktop/chat-archive-store';
import type { ChatController } from '@gyblos/desktop/chat-controller';

import { conversation, files, model } from './support/chat-archive-fixture';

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

void test('incremental saves preserve exact quiescent archive bytes and restore data', async () => {
  const io = files();
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  const encoder = new ChatArchiveEncoder();
  const chat = conversation();
  saveEncoded(store, encoder, chat, loaded.generation, 1);
  chat.setDraft('Updated draft');
  saveEncoded(store, encoder, chat, loaded.generation, 2);
  chat.pinChat('first', true);
  saveEncoded(store, encoder, chat, loaded.generation, 3);
  chat.startPayment('Streaming question', model, 'streamed', 'b'.repeat(64));
  saveEncoded(store, encoder, chat, loaded.generation, 4);
  chat.appendBuyer('first', 'streamed', 'partial answer');
  saveEncoded(store, encoder, chat, loaded.generation, 5);
  chat.completePayment('first', 'streamed', 'partial answer final', model);
  saveEncoded(store, encoder, chat, loaded.generation, 6);
  chat.renameChat('first', 'Renamed archive');
  saveEncoded(store, encoder, chat, loaded.generation, 7);
  await store.settled();
  const archive = projectChatArchive(chat.getSnapshot());
  assert.ok(archive);
  assert.equal(await io.read(), JSON.stringify(archive));
  const restarted = new ChatArchiveStore(io);
  assert.deepEqual((await restarted.load()).archive, archive);
  await restarted.close();
  await store.close();
});

void test('archive-invisible controller changes do not produce a new save', () => {
  const encoder = new ChatArchiveEncoder();
  const chat = conversation();
  const first = encoder.encode(chat.getSnapshot(), 1, 1);
  assert.ok(first);
  assert.equal(first.changed, true);
  chat.setNotice('Runtime-only notice');
  const second = encoder.encode(chat.getSnapshot(), 1, 2);
  assert.ok(second);
  assert.equal(second.changed, false);
});

void test('a small draft update uses a small fraction of the full archive payload', () => {
  const encoder = new ChatArchiveEncoder();
  const chat = conversation();
  for (let index = 0; index < 24; index++) {
    chat.newChat('conversation-' + index);
    chat.startPayment('Question ' + index, model, 'paid-' + index);
    chat.completePayment(
      'conversation-' + index,
      'paid-' + index,
      'answer sentence '.repeat(1200),
      model,
    );
  }
  const first = encoder.encode(chat.getSnapshot(), 1, 1);
  assert.ok(first);
  chat.setDraft('small draft edit');
  const second = encoder.encode(chat.getSnapshot(), 1, 2);
  assert.ok(second);
  assert.equal(second.changed, true);
  const archive: ChatArchive | null = projectChatArchive(chat.getSnapshot());
  assert.ok(archive);
  const archiveBytes = Buffer.byteLength(JSON.stringify(archive));
  const payloadBytes = Buffer.byteLength(JSON.stringify(second.request));
  assert.ok(
    payloadBytes < archiveBytes / 10,
    `payload ${payloadBytes} was not below one tenth of archive ${archiveBytes}`,
  );
});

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
