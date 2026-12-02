// Local conversation persistence uses temporary files and synthetic text only.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { desktopChatPaths } from '@gyblos/config/home-desktop';
import { createChatArchiveHandlers } from '@gyblos/desktop/chat-archive-handlers';
import {
  CHAT_FAILURE,
  CHAT_STORAGE,
  parseChatArchive,
  projectChatArchive,
  restoreChatArchive,
} from '@gyblos/desktop/chat-archive-model';
import { createChatArchiveStorage } from '@gyblos/desktop/chat-archive-storage';
import { ChatArchiveStore } from '@gyblos/desktop/chat-archive-store';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { MESSAGE_STATE } from '@gyblos/desktop/chat-state';
import { PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { DEMO_AUTH } from '@gyblos/desktop/demo-account';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { writePrivateFile } from '@gyblos/runtime/private-file';

import { conversation, files, model } from './support/chat-archive-fixture';

void test('conversation archive preserves draft, source, date and session link without runtime or credentials', () => {
  const chat = conversation();
  const archive = projectChatArchive(chat.getSnapshot());
  assert.ok(archive);
  const restored = restoreChatArchive(archive);
  assert.equal(restored.sessions[0]?.draft, 'Unsent draft');
  assert.equal(restored.sessions[0]?.messages[0]?.sentAt, 123);
  assert.equal(
    restored.sessions[0]?.messages[1]?.paymentMethod,
    PAYMENT_METHOD.USDC,
  );
  assert.equal(
    restored.sessions[0]?.messages[1]?.paymentSessionId,
    'a'.repeat(64),
  );
  assert.equal(restored.sessions[0]?.paymentRun, null);
  assert.doesNotMatch(
    JSON.stringify(archive),
    /paymentRun|approval|authorization|captureId|apiKey|image|run/,
  );
});
void test('restoring unfinished responses cannot resume inference or claim completion', () => {
  const chat = conversation();
  chat.startPayment('Unfinished paid question', model, 'pending');
  chat.newChat('preview');
  chat.start(
    'Preview question',
    model,
    [],
    'preview-run',
    () => DEMO_AUTH.APPROVED,
  );
  const archive = projectChatArchive(chat.getSnapshot());
  assert.ok(archive);
  const restored = restoreChatArchive(archive);
  assert.equal(
    restored.sessions[0]?.messages.at(-1)?.state,
    MESSAGE_STATE.STOPPED,
  );
  assert.equal(
    restored.sessions[1]?.messages.at(-1)?.state,
    MESSAGE_STATE.STOPPED,
  );
  for (const session of restored.sessions) {
    assert.equal(session.run, null);
    assert.equal(session.paymentRun, null);
  }
});
void test('untrusted archives cannot add remote artwork, unknown tools, forged runtime or invalid timestamps', () => {
  const archive = projectChatArchive(conversation().getSnapshot())!;
  const first = archive.sessions[0]!;
  const message = first.messages[0]!;
  for (const patch of [
    {
      model: {
        ...message.model,
        image: { src: 'https://example.invalid/secret' },
      },
    },
    { tools: ['unknown'] },
    { sentAt: Number.MAX_SAFE_INTEGER },
    { paymentSessionId: 'PROVIDER_ORDER_SECRET' },
    { authorizationId: 'SECRET' },
    { failureReason: 'REMOTE_ERROR_CANARY' },
    { failureReason: BUYER_KEY_CODES.REVIEW },
  ])
    assert.equal(
      parseChatArchive({
        ...archive,
        sessions: [{ ...first, messages: [{ ...message, ...patch }] }],
      }),
      null,
    );
  assert.equal(
    parseChatArchive({ ...archive, sessions: [{ ...first, run: {} }] }),
    null,
  );
  assert.equal(parseChatArchive({ ...archive, activeId: 'absent' }), null);
  assert.equal(
    parseChatArchive({ ...archive, sessions: [first, first] }),
    null,
  );
});
void test('store writes only the newest accepted snapshot, survives restart and rejects stale writers', async () => {
  const io = files();
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  const chat = conversation();
  assert.equal(
    store.save({
      generation: loaded.generation,
      sequence: 1,
      archive: projectChatArchive(chat.getSnapshot()),
    }).available,
    true,
  );
  chat.setDraft('Latest draft');
  store.save({
    generation: loaded.generation,
    sequence: 2,
    archive: projectChatArchive(chat.getSnapshot()),
  });
  await store.settled();
  assert.equal(store.status().savedSequence, 2);
  const next = await store.load();
  assert.equal(
    store.save({
      generation: loaded.generation,
      sequence: 99,
      archive: projectChatArchive(conversation().getSnapshot()),
    }).available,
    false,
  );
  assert.equal(next.archive?.sessions[0]?.draft, 'Latest draft');
  const restarted = new ChatArchiveStore(io);
  assert.equal(
    (await restarted.load()).archive?.sessions[0]?.draft,
    'Latest draft',
  );
});
void test('a damaged archive remains intact and cannot be replaced with a blank conversation', async () => {
  let writes = 0;
  const store = new ChatArchiveStore({
    read: async () => '{broken',
    write: async () => {
      writes++;
    },
  });
  const loaded = await store.load();
  assert.equal(loaded.available, false);
  assert.equal(
    store.save({
      generation: loaded.generation,
      sequence: 1,
      archive: projectChatArchive(conversation().getSnapshot()),
    }).available,
    false,
  );
  assert.equal(writes, 0);
});
void test('save accepts immediately while disk is pending and a write failure never claims saved', async () => {
  let reject: ((error: Error) => void) | undefined;
  const pending = new Promise<void>((_resolve, rejectWrite) => {
    reject = rejectWrite;
  });
  const store = new ChatArchiveStore({
    read: async () => undefined,
    write: async () => pending,
  });
  const loaded = await store.load();
  const accepted = store.save({
    generation: loaded.generation,
    sequence: 1,
    archive: projectChatArchive(conversation().getSnapshot()),
  });
  assert.equal(accepted.available, true);
  assert.equal(accepted.savedSequence, 0);
  reject?.(new Error('disk'));
  await store.settled();
  assert.equal(store.status().available, false);
  assert.equal(store.status().savedSequence, 0);
});
void test('only the owning main frame may read or write conversations', async () => {
  const store = new ChatArchiveStore(files());
  const contents = {};
  const frame = {};
  let destroyed = false;
  const handlers = createChatArchiveHandlers(store, {
    contents,
    mainFrame: () => frame,
    destroyed: () => destroyed,
  });
  const owner = { sender: contents, senderFrame: frame };
  assert.equal(
    (await handlers.load({ ...owner, senderFrame: {} }, [])).available,
    false,
  );
  assert.equal((await handlers.load(owner, [{}])).available, false);
  const loaded = await handlers.load(owner, []);
  assert.equal(loaded.available, true);
  destroyed = true;
  assert.equal(
    handlers.save(owner, [
      {
        generation: loaded.generation,
        sequence: 1,
        archive: projectChatArchive(conversation().getSnapshot()),
      },
    ]).available,
    false,
  );
});
void test('private local conversation file survives close and reopen with owner-only access', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'gyblos-chat-archive-'));
  const storage = createChatArchiveStorage(profile);
  try {
    const loaded = await storage.store.load();
    const chat = conversation();
    chat.pinChat(chat.getSnapshot().activeId, true);
    storage.store.save({
      generation: loaded.generation,
      sequence: 1,
      archive: projectChatArchive(chat.getSnapshot()),
    });
    await storage.close();
    const paths = desktopChatPaths(profile);
    const transcript = await readFile(paths.state, 'utf8');
    assert.match(transcript, /Synthetic answer/);
    assert.doesNotMatch(transcript, /"pinned"/);
    if (process.platform !== 'win32')
      assert.equal((await stat(paths.state)).mode & 0o777, 0o600);
    const reopened = createChatArchiveStorage(profile);
    assert.equal(
      (await reopened.store.load()).archive?.sessions[0]?.draft,
      'Unsent draft',
    );
    assert.equal(
      (await reopened.store.load()).archive?.sessions[0]?.pinned,
      true,
    );
    await reopened.close();
  } finally {
    await storage.close();
    await rm(profile, { recursive: true, force: true });
  }
});
void test('oversized messages fail validation without changing the saved archive', () => {
  const archive = projectChatArchive(conversation().getSnapshot())!;
  const first = archive.sessions[0]!;
  assert.equal(
    parseChatArchive({
      ...archive,
      sessions: [
        { ...first, draft: 'x'.repeat(CHAT_STORAGE.MAX_TEXT_CHARACTERS + 1) },
      ],
    }),
    null,
  );
});

void test('loading a new renderer freezes old writes until it receives a fresh generation', async () => {
  let release: (() => void) | undefined;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const store = new ChatArchiveStore({
    read: async () => undefined,
    write: async () => waiting,
  });
  const first = await store.load();
  store.save({
    generation: first.generation,
    sequence: 1,
    archive: projectChatArchive(conversation().getSnapshot()),
  });
  const loading = store.load();
  assert.equal(
    store.save({
      generation: first.generation,
      sequence: 2,
      archive: projectChatArchive(conversation().getSnapshot()),
    }).available,
    false,
  );
  release?.();
  assert.equal((await loading).available, true);
});
void test('closing waits for an already started load and refuses subsequent writes', async () => {
  let release: (() => void) | undefined;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const store = new ChatArchiveStore({
    read: async () => {
      await waiting;
      return undefined;
    },
    write: async () => {},
  });
  const opening = store.load();
  let closed = false;
  const closing = store.close().then(() => {
    closed = true;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(closed, false);
  release?.();
  const loaded = await opening;
  await closing;
  assert.equal(loaded.available, false);
  assert.equal(store.status().available, false);
});

void test('pending preview prefixes survive restoration as stopped responses', () => {
  const chat = new ChatController('preview');
  chat.start('Question', model, [], 'preview-run', () => DEMO_AUTH.APPROVED);
  const snapshot = chat.getSnapshot();
  const session = snapshot.sessions[0]!;
  const archive = projectChatArchive({
    ...snapshot,
    sessions: [
      {
        ...session,
        messages: [
          session.messages[0]!,
          { ...session.messages[1]!, text: 'Already shown prefix' },
        ],
      },
    ],
  })!;
  const restored = restoreChatArchive(archive);
  assert.equal(restored.sessions[0]?.messages[1]?.text, 'Already shown prefix');
  assert.equal(restored.sessions[0]?.messages[1]?.state, MESSAGE_STATE.STOPPED);
});

void test('pinned and renamed conversations survive reopening and deletion removes the archived conversation', () => {
  const chat = new ChatController('original');
  chat.setDraft('Local draft');
  chat.renameChat('original', 'Renamed');
  chat.pinChat('original', true);
  const archive = projectChatArchive(chat.getSnapshot());
  assert.ok(archive);
  const reopened = new ChatController('empty');
  reopened.restoreArchive(archive);
  assert.equal(reopened.getSnapshot().sessions[0]?.title, 'Renamed');
  assert.equal(reopened.getSnapshot().sessions[0]?.pinned, true);
  reopened.deleteChat('original', 'next');
  assert.deepEqual(
    reopened.getSnapshot().sessions.map((s) => s.id),
    ['next'],
  );
  assert.equal(reopened.getSnapshot().activeId, 'next');
});

for (const reason of [
  CHAT_FAILURE.KEY_REVIEW,
  CHAT_FAILURE.KEY_REVIEW_NOT_SENT,
]) {
  void test(`a failed USDC turn reopens with ${reason}, its text and later draft`, () => {
    const chat = new ChatController('first');
    chat.startPayment('Question', model, 'paid');
    const partial =
      reason === CHAT_FAILURE.KEY_REVIEW ? '```ts\nconst partial =' : '';
    if (partial) chat.appendBuyer('first', 'paid', partial);
    chat.setDraft('Newer draft');
    chat.failPayment('first', 'paid', 'REMOTE_ERROR_CANARY', reason);
    const archive = projectChatArchive(chat.getSnapshot());
    assert.ok(archive);
    const restored = restoreChatArchive(archive).sessions[0]!;
    assert.equal(restored.messages.at(-1)?.failureReason, reason);
    assert.equal(restored.messages.at(-1)?.text, partial);
    assert.equal(restored.messages.at(-1)?.paymentMethod, PAYMENT_METHOD.USDC);
    assert.equal(restored.draft, 'Newer draft');
    assert.equal(restored.paymentRun, null);
    assert.equal(restored.run, null);
    assert.doesNotMatch(JSON.stringify(archive), /REMOTE_ERROR_CANARY/);
  });
}

void test('a legacy PayPal Sandbox archive is refused whole, keeps saving off and stays untouched on disk', async () => {
  const legacy = [
    { paymentMethod: 'paypal-sandbox' },
    { failureReason: 'paypal-prompt-invalid' },
    {
      paymentMethod: 'paypal-sandbox',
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
