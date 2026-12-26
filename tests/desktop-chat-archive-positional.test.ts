import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatArchiveEncoder } from '@gyblos/desktop/chat-archive-client';
import {
  CHAT_STORAGE,
  projectChatArchive,
  type ArchivedMessage,
  type ChatArchive,
} from '@gyblos/desktop/chat-archive-model';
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
function byteCapArchive(): ChatArchive {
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
          bulkMessage(index, 'x'.repeat(base + (index < remainder ? 1 : 0))),
        ),
      },
    ],
  };
}
function byteCapSnapshot(): ChatSnapshot {
  const archive = byteCapArchive();
  assert.equal(
    Buffer.byteLength(JSON.stringify(archive)),
    CHAT_STORAGE.MAX_BYTES,
  );
  return {
    activeId: archive.activeId,
    sessions: archive.sessions.map((session) => ({
      ...session,
      draftRevision: 0,
      notice: '',
      blocked: null,
      run: null,
      paymentRun: null,
    })),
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
  assert.ok(
    reordered.sessions[0]!.messages.every((message) =>
      Object.isFrozen(message),
    ),
  );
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

void test('positional canonical accounting rejects exact byte-cap overflows', () => {
  const encoder = new ChatArchiveEncoder();
  const snapshot = byteCapSnapshot();
  const first = encoder.encode(snapshot, 1, 1);
  assert.ok(first);
  assert.equal(first.changed, true);
  const session = snapshot.sessions[0]!;
  const oversizedMessage = {
    ...snapshot,
    sessions: [
      {
        ...session,
        messages: session.messages.map((message, index) =>
          index === 0 ? { ...message, text: `${message.text}x` } : message,
        ),
      },
    ],
  };
  assert.equal(encoder.encode(oversizedMessage, 1, 2), null);
  const oversizedDraft = {
    ...snapshot,
    sessions: [{ ...session, draft: 'x' }],
  };
  assert.equal(encoder.encode(oversizedDraft, 1, 3), null);
  const oversizedPin: ChatSnapshot = {
    ...snapshot,
    sessions: [{ ...session, pinned: true }],
  };
  assert.equal(encoder.encode(oversizedPin, 1, 4), null);
});

void test('archive-equivalent activity copies stay cached when shared positionally', () => {
  const encoder = new ChatArchiveEncoder();
  const chat = streamingChat();
  assert.ok(encoder.encode(chat.getSnapshot(), 1, 1));
  chat.setSellerBusy('first', 'paid', true);
  const busy = encoder.encode(chat.getSnapshot(), 1, 2);
  assert.ok(busy);
  assert.equal(busy.changed, false);
  const snapshot = chat.getSnapshot();
  const assistant = snapshot.sessions[0]!.messages.find(
    (message) => message.id === 'paid-assistant',
  );
  assert.ok(assistant);
  const shared = {
    ...snapshot,
    sessions: [
      ...snapshot.sessions,
      {
        id: 'shared-copy',
        title: 'Shared copy',
        draft: '',
        draftRevision: 0,
        notice: '',
        blocked: null,
        messages: [assistant],
        run: null,
        paymentRun: null,
      },
    ],
  };
  const encoded = encoder.encode(shared, 1, 3);
  assert.ok(encoded);
  assert.deepEqual(encoded.request.archive.sessions, [
    { cacheKey: 's0' },
    {
      cacheKey: 's1',
      value: {
        id: 'shared-copy',
        title: 'Shared copy',
        draft: '',
        messages: [{ cacheKey: 'm1' }],
      },
    },
  ]);
});
