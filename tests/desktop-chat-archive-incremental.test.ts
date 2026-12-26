import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ChatArchiveClient,
  ChatArchiveEncoder,
} from '@gyblos/desktop/chat-archive-client';
import {
  CHAT_FAILURE,
  parseChatArchive,
  projectChatArchive,
  type ChatArchive,
} from '@gyblos/desktop/chat-archive-model';
import { ChatArchiveStore } from '@gyblos/desktop/chat-archive-store';
import { ChatController } from '@gyblos/desktop/chat-controller';
import {
  RESPONSE_COST_KIND,
  RESPONSE_COST_UNIT,
} from '@gyblos/desktop/response-metrics';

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

void test('an empty conversation serializes exact canonical bytes', async () => {
  const io = files();
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  const encoder = new ChatArchiveEncoder();
  const chat = new ChatController('empty', () => 123);
  const encoded = encoder.encode(chat.getSnapshot(), loaded.generation, 1);
  assert.ok(encoded);
  assert.equal(store.save(encoded.request).available, true);
  await store.settled();
  assert.equal(
    await io.read(),
    JSON.stringify(projectChatArchive(chat.getSnapshot())),
  );
  await store.close();
});

void test('rapid draft and streaming saves coalesce to exact newest bytes', async () => {
  let release = () => {};
  const firstWrite = new Promise<void>((resolve) => {
    release = resolve;
  });
  let text: string | undefined;
  let writes = 0;
  const store = new ChatArchiveStore({
    read: async () => undefined,
    write: async (value) => {
      writes++;
      if (writes === 1) await firstWrite;
      text = value;
    },
  });
  const loaded = await store.load();
  const encoder = new ChatArchiveEncoder();
  const chat = conversation();
  saveEncoded(store, encoder, chat, loaded.generation, 1);
  chat.setDraft('Rapid draft');
  saveEncoded(store, encoder, chat, loaded.generation, 2);
  chat.startPayment('Streaming question', model, 'streamed', 'b'.repeat(64));
  saveEncoded(store, encoder, chat, loaded.generation, 3);
  chat.appendBuyer('first', 'streamed', 'rapid partial');
  saveEncoded(store, encoder, chat, loaded.generation, 4);
  release();
  await store.settled();
  assert.ok(writes >= 2);
  assert.equal(store.status().savedSequence, 4);
  assert.equal(text, JSON.stringify(projectChatArchive(chat.getSnapshot())));
  await store.close();
});

void test('compressed saves preserve canonical bytes for optional metadata', async () => {
  const chat = new ChatController('first', () => 123);
  chat.startPayment(
    'Unicode prompt “quoted” 😊\nwith a newline',
    model,
    'paid',
    'a'.repeat(64),
  );
  chat.completePayment(
    'first',
    'paid',
    'Unicode answer “quoted” 😊\nwith a newline',
    model,
    {
      inputTokens: 12,
      outputTokens: 8,
      firstTokenMs: 3,
      generationMs: 4,
      responseMs: 9,
      cost: {
        amount: '1',
        unit: RESPONSE_COST_UNIT.ATOMIC,
        kind: RESPONSE_COST_KIND.SETTLED,
      },
    },
    { depositAtomic: '1000000', seller: 'abcd…ef01' },
  );
  chat.startPayment('Refused question', model, 'refused', 'b'.repeat(64));
  chat.failPayment(
    'first',
    'refused',
    'synthetic refusal',
    CHAT_FAILURE.CHANNEL_ASK,
    'abcd…ef01',
  );
  const projected = projectChatArchive(chat.getSnapshot());
  assert.ok(projected);
  const session = projected.sessions[0]!;
  const archive = parseChatArchive({
    ...projected,
    sessions: [
      {
        ...session,
        messages: session.messages.map((message) =>
          message.id === 'paid-assistant'
            ? { ...message, reasoning: 'low' }
            : message,
        ),
      },
    ],
  });
  assert.ok(archive);
  const io = files();
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  assert.equal(
    store.save(archiveSave(loaded.generation, 1, archive)).available,
    true,
  );
  await store.settled();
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

void test('seller-busy activity copies do not produce an archive save', async () => {
  const backing = files();
  let writes = 0;
  const store = new ChatArchiveStore({
    read: backing.read,
    write: async (value) => {
      writes++;
      await backing.write(value);
    },
  });
  const chat = new ChatController('first', () => 123);
  chat.startPayment('Synthetic question', model, 'paid', 'a'.repeat(64));
  const client = new ChatArchiveClient(
    chat,
    {
      load: () => store.load(),
      save: async (request) => store.save(request),
      status: async () => store.status(),
    },
    () => {},
  );
  try {
    await client.start();
    chat.setDraft('Unsent draft');
    await store.settled();
    assert.equal(store.status().savedSequence, 1);
    assert.equal(writes, 1);
    const before = projectChatArchive(chat.getSnapshot());
    assert.ok(before);
    const beforeBytes = JSON.stringify(before);
    assert.equal(await backing.read(), beforeBytes);
    const message = chat.getSnapshot().sessions[0]?.messages.at(-1);
    assert.equal(message?.activity?.sellerBusy, undefined);
    chat.setSellerBusy('first', 'paid', true);
    assert.equal(
      chat.getSnapshot().sessions[0]?.messages.at(-1)?.activity?.sellerBusy,
      true,
    );
    await store.settled();
    const after = projectChatArchive(chat.getSnapshot());
    assert.ok(after);
    assert.equal(JSON.stringify(after), beforeBytes);
    assert.equal(writes, 1);
    assert.equal(store.status().savedSequence, 1);
    assert.equal(await backing.read(), beforeBytes);
    chat.appendBuyer('first', 'paid', 'Visible archived text');
    await store.settled();
    assert.equal(writes, 2);
    assert.equal(store.status().savedSequence, 2);
    assert.equal(
      await backing.read(),
      JSON.stringify(projectChatArchive(chat.getSnapshot())),
    );
    assert.notEqual(await backing.read(), beforeBytes);
  } finally {
    client.close();
    await store.close();
  }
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

void test('the encoder freezes archived inputs without freezing runtime-only state', () => {
  const encoder = new ChatArchiveEncoder();
  const chat = new ChatController('first', () => 123);
  chat.startPayment('Streaming question', model, 'streamed');
  const encoded = encoder.encode(chat.getSnapshot(), 1, 1);
  assert.ok(encoded);
  const session = chat.getSnapshot().sessions[0]!;
  const message = session.messages[1]!;
  assert.equal(Object.isFrozen(session), true);
  assert.equal(Object.isFrozen(session.messages), true);
  assert.equal(Object.isFrozen(message), true);
  assert.equal(Object.isFrozen(message.model), true);
  assert.equal(Object.isFrozen(message.activity), false);
  assert.equal(Object.isFrozen(session.paymentRun), false);
});

void test('one shared message object is defined once across conversations', async () => {
  const io = files();
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  const encoder = new ChatArchiveEncoder();
  const chat = conversation();
  const first = chat.getSnapshot().sessions[0]!;
  const shared = first.messages[0]!;
  const snapshot = {
    ...chat.getSnapshot(),
    sessions: [first, { ...first, id: 'shared-copy', messages: [shared] }],
  };
  const encoded = encoder.encode(snapshot, loaded.generation, 1);
  assert.ok(encoded);
  assert.equal(store.save(encoded.request).available, true);
  await store.settled();
  assert.equal(await io.read(), JSON.stringify(projectChatArchive(snapshot)));
  const withoutCopy = { ...snapshot, sessions: [first] };
  const removed = encoder.encode(withoutCopy, loaded.generation, 2);
  assert.ok(removed);
  assert.equal(store.save(removed.request).available, true);
  const changedFirst = { ...first, draft: 'shared draft' };
  const changed = { ...withoutCopy, sessions: [changedFirst] };
  const changedEncoded = encoder.encode(changed, loaded.generation, 3);
  assert.ok(changedEncoded);
  assert.equal(store.save(changedEncoded.request).available, true);
  await store.settled();
  assert.equal(await io.read(), JSON.stringify(projectChatArchive(changed)));
  await store.close();
});

void test('deleting and restoring a conversation resends evicted cache entries', async () => {
  const io = files();
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  const encoder = new ChatArchiveEncoder();
  const chat = conversation();
  chat.newChat('second');
  saveEncoded(store, encoder, chat, loaded.generation, 1);
  const removed = chat
    .getSnapshot()
    .sessions.find((session) => session.id === 'first');
  assert.ok(removed);
  chat.deleteChat('first', 'replacement');
  saveEncoded(store, encoder, chat, loaded.generation, 2);
  const restored = {
    ...chat.getSnapshot(),
    sessions: [removed, ...chat.getSnapshot().sessions],
  };
  const encoded = encoder.encode(restored, loaded.generation, 3);
  assert.ok(encoded);
  assert.equal(encoded.changed, true);
  assert.equal(store.save(encoded.request).available, true);
  await store.settled();
  assert.equal(await io.read(), JSON.stringify(projectChatArchive(restored)));
  await store.close();
});

void test('compressed saves keep pin sidecar file bytes exactly canonical', async () => {
  const io = files();
  const pinWrites: string[] = [];
  const store = new ChatArchiveStore({
    ...io,
    readPins: async () => [],
    writePins: async (ids) => {
      pinWrites.push(JSON.stringify(ids));
    },
  });
  const loaded = await store.load();
  const chat = conversation();
  chat.pinChat('first', true);
  const archive = projectChatArchive(chat.getSnapshot());
  assert.ok(archive);
  assert.equal(
    store.save(archiveSave(loaded.generation, 1, archive)).available,
    true,
  );
  await store.settled();
  const stripped = {
    ...archive,
    sessions: archive.sessions.map(
      ({ pinned: _pinned, ...session }) => session,
    ),
  };
  assert.equal(await io.read(), JSON.stringify(stripped));
  assert.deepEqual(pinWrites, [JSON.stringify(['first'])]);
  await store.close();
});
