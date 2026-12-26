import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatArchiveEncoder } from '@gyblos/desktop/chat-archive-client';
import { projectChatArchive } from '@gyblos/desktop/chat-archive-model';
import { ChatArchiveStore } from '@gyblos/desktop/chat-archive-store';
import { ChatController } from '@gyblos/desktop/chat-controller';
import type { ChatMessage, ChatSnapshot } from '@gyblos/desktop/chat-state';

import { files, model } from './support/chat-archive-fixture';

function replaceMessages(
  snapshot: ChatSnapshot,
  messages: readonly ChatMessage[],
): ChatSnapshot {
  return {
    ...snapshot,
    sessions: snapshot.sessions.map((session, index) =>
      index === 0 ? { ...session, messages: [...messages] } : session,
    ),
  };
}
function streamingChat() {
  const chat = new ChatController('first', () => 123);
  chat.startPayment('Synthetic question', model, 'paid', 'a'.repeat(64));
  return chat;
}

void test('positional streaming and draft updates keep exact compressed cache references', () => {
  const encoder = new ChatArchiveEncoder();
  const chat = streamingChat();
  const first = encoder.encode(chat.getSnapshot(), 1, 1);
  assert.ok(first);
  assert.equal(first.changed, true);
  chat.appendBuyer('first', 'paid', 'partial');
  const appended = encoder.encode(chat.getSnapshot(), 1, 2);
  assert.ok(appended);
  assert.equal(appended.changed, true);
  const firstProjection = projectChatArchive(chat.getSnapshot());
  assert.ok(firstProjection);
  assert.deepEqual(appended.request.archive.sessions, [
    {
      cacheKey: 's1',
      value: {
        id: 'first',
        title: 'Synthetic question',
        draft: '',
        messages: [
          { cacheKey: 'm0' },
          { cacheKey: 'm2', value: firstProjection.sessions[0]!.messages[1] },
        ],
      },
    },
  ]);
  chat.appendBuyer('first', 'paid', ' more');
  const appendedAgain = encoder.encode(chat.getSnapshot(), 1, 3);
  assert.ok(appendedAgain);
  const secondProjection = projectChatArchive(chat.getSnapshot());
  assert.ok(secondProjection);
  assert.deepEqual(appendedAgain.request.archive.sessions, [
    {
      cacheKey: 's2',
      value: {
        id: 'first',
        title: 'Synthetic question',
        draft: '',
        messages: [
          { cacheKey: 'm0' },
          { cacheKey: 'm3', value: secondProjection.sessions[0]!.messages[1] },
        ],
      },
    },
  ]);
  chat.setDraft('positional draft');
  const draft = encoder.encode(chat.getSnapshot(), 1, 4);
  assert.ok(draft);
  assert.deepEqual(draft.request.archive.sessions, [
    {
      cacheKey: 's3',
      value: {
        id: 'first',
        title: 'Synthetic question',
        draft: 'positional draft',
        messages: [{ cacheKey: 'm0' }, { cacheKey: 'm3' }],
      },
    },
  ]);
  chat.setSellerBusy('first', 'paid', true);
  const busy = encoder.encode(chat.getSnapshot(), 1, 5);
  assert.ok(busy);
  assert.equal(busy.changed, false);
  assert.deepEqual(busy.request.archive.sessions, [{ cacheKey: 's3' }]);
});

void test('structural fallbacks and invalid inputs preserve exact archive bytes', async () => {
  const io = files();
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  const encoder = new ChatArchiveEncoder();
  const chat = streamingChat();
  let sequence = 1;
  const save = (snapshot: ChatSnapshot) => {
    const encoded = encoder.encode(snapshot, loaded.generation, sequence++);
    assert.ok(encoded);
    assert.equal(encoded.changed, true);
    assert.equal(store.save(encoded.request).available, true);
  };
  const expectExact = async (snapshot: ChatSnapshot) => {
    await store.settled();
    assert.equal(await io.read(), JSON.stringify(projectChatArchive(snapshot)));
  };
  save(chat.getSnapshot());
  await expectExact(chat.getSnapshot());
  const insertedMessage: ChatMessage = {
    id: 'inserted-user',
    role: 'user',
    state: 'complete',
    text: 'Inserted question',
    model,
    tools: [],
    paymentMethod: 'usdc',
    sentAt: 124,
  };
  const inserted = replaceMessages(chat.getSnapshot(), [
    ...chat.getSnapshot().sessions[0]!.messages,
    insertedMessage,
  ]);
  save(inserted);
  await expectExact(inserted);
  const reordered = replaceMessages(
    inserted,
    [...inserted.sessions[0]!.messages].reverse(),
  );
  save(reordered);
  await expectExact(reordered);
  const unsupported = JSON.parse(JSON.stringify(reordered));
  unsupported.sessions[0].messages[0].paymentMethod = 'future-method';
  save(unsupported);
  await expectExact(unsupported);
  const duplicate = JSON.parse(JSON.stringify(reordered));
  duplicate.sessions[0].messages[0].id = duplicate.sessions[0].messages[1].id;
  assert.equal(encoder.encode(duplicate, loaded.generation, sequence++), null);
  const recovered = {
    ...reordered,
    sessions: reordered.sessions.map((session, index) =>
      index === 0 ? { ...session, draft: 'after fallback' } : session,
    ),
  };
  save(recovered);
  await expectExact(recovered);
  await store.close();
});
