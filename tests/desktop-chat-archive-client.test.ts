// Exercises hydration and autosave status through the real local client and synthetic bridge.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatArchiveClient } from '@gyblos/desktop/chat-archive-client';
import {
  CHAT_STORAGE,
  CHAT_STORAGE_STATE,
  parseChatArchive,
  projectChatArchive,
  type ChatArchiveState,
} from '@gyblos/desktop/chat-archive-model';
import { ChatArchiveStore } from '@gyblos/desktop/chat-archive-store';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { DEMO_AUTH } from '@gyblos/desktop/demo-account';

import {
  archiveSave,
  conversation,
  files,
  model,
} from './support/chat-archive-fixture';

void test('a delayed history restore blocks suggested drafts and sends until hydration completes', async () => {
  const chat = new ChatController('preview');
  const saved = projectChatArchive(conversation().getSnapshot())!;
  let resolve: ((archive: typeof saved) => void) | undefined;
  const pending = new Promise<typeof saved>((done) => {
    resolve = done;
  });
  const client = new ChatArchiveClient(
    chat,
    {
      load: async () => ({
        available: true,
        generation: 1,
        savedSequence: 0,
        archive: await pending,
      }),
      save: async (request) => ({
        available: true,
        generation: 1,
        savedSequence: request.sequence,
      }),
      status: async () => ({
        available: true,
        generation: 1,
        savedSequence: 0,
      }),
    },
    () => {},
  );
  try {
    const loading = client.start();
    chat.setDraft('Suggested prompt clicked during loading');
    let authorizations = 0;
    assert.equal(
      chat.start('Question', model, [], 'early', () => {
        authorizations++;
        return DEMO_AUTH.APPROVED;
      }),
      false,
    );
    chat.newChat('early-chat');
    assert.equal(chat.getSnapshot().sessions.length, 1);
    assert.equal(chat.getSnapshot().sessions[0]?.draft, '');
    assert.equal(authorizations, 0);
    resolve?.(saved);
    await loading;
    assert.equal(chat.getSnapshot().sessions[0]?.draft, 'Unsent draft');
    chat.setDraft('Suggested prompt after loading');
    assert.equal(
      chat.getSnapshot().sessions[0]?.draft,
      'Suggested prompt after loading',
    );
  } finally {
    client.close();
  }
});
void test('undoing an oversized draft recovers the saved indicator without another write', async () => {
  const store = new ChatArchiveStore(files());
  const chat = new ChatController('first');
  const states: ChatArchiveState[] = [];
  const client = new ChatArchiveClient(
    chat,
    {
      load: () => store.load(),
      save: async (request) => store.save(request),
      status: async () => store.status(),
    },
    (state) => states.push(state),
  );
  try {
    await client.start();
    chat.setDraft('Saved draft');
    await store.settled();
    await client.refresh();
    assert.equal(states.at(-1), CHAT_STORAGE_STATE.SAVED);
    const previous = store.status().savedSequence;
    chat.setDraft('x'.repeat(CHAT_STORAGE.MAX_TEXT_CHARACTERS + 1));
    assert.equal(states.at(-1), CHAT_STORAGE_STATE.UNAVAILABLE);
    chat.setDraft('Saved draft');
    assert.equal(states.at(-1), CHAT_STORAGE_STATE.SAVED);
    assert.equal(store.status().savedSequence, previous);
  } finally {
    client.close();
    await store.close();
  }
});

void test('a reader preserves history with unsupported turn metadata', async () => {
  const archive = projectChatArchive(conversation().getSnapshot())!;
  const bytes = JSON.stringify({
    ...archive,
    sessions: archive.sessions.map((session) => ({
      ...session,
      messages: session.messages.map((message) => ({
        ...message,
        futureField: true,
      })),
    })),
  });
  const storage = files();
  await storage.write(bytes);
  const store = new ChatArchiveStore(storage);
  const loaded = await store.load();
  assert.equal(loaded.available, false);
  assert.equal(
    store.save(archiveSave(loaded.generation, 1, archive)).available,
    false,
  );
  await store.close();
  assert.equal(await storage.read(), bytes);
});

void test('a mixed archive drops messages with unsupported payment methods and keeps saving', async () => {
  const archive = projectChatArchive(conversation().getSnapshot())!;
  const session = archive.sessions[0]!;
  const mixed = {
    ...archive,
    sessions: [
      {
        ...session,
        messages: [
          ...session.messages,
          {
            ...session.messages[0]!,
            id: 'legacy-user',
            paymentMethod: 'obsolete-method',
          },
          {
            ...session.messages[1]!,
            id: 'legacy-assistant',
            paymentMethod: 'obsolete-method',
          },
        ],
      },
    ],
  };
  const parsed = parseChatArchive(mixed);
  assert.equal(parsed?.sessions[0]?.messages.length, session.messages.length);
  assert.equal(parsed?.sessions[0]?.draft, 'Unsent draft');
  const storage = files();
  await storage.write(JSON.stringify(mixed));
  const store = new ChatArchiveStore(storage);
  const loaded = await store.load();
  assert.equal(loaded.available, true);
  const persisted = await storage.read();
  assert.doesNotMatch(persisted ?? '', /obsolete-method/);
  assert.match(persisted ?? '', /Synthetic answer/);
  assert.equal(
    parseChatArchive(JSON.parse(persisted ?? ''))?.sessions[0]?.draft,
    'Unsent draft',
  );
  assert.equal(
    loaded.archive?.sessions[0]?.messages.length,
    session.messages.length,
  );
  assert.equal(
    store.save(
      archiveSave(
        loaded.generation,
        1,
        projectChatArchive(conversation().getSnapshot())!,
      ),
    ).available,
    true,
  );
  await store.settled();
  assert.equal(store.status().savedSequence, 1);
  await store.close();
});

void test('a mixed archive keeps embedded pins when unsupported messages are sanitized on load', async () => {
  const chat = conversation();
  chat.pinChat(chat.getSnapshot().activeId, true);
  const archive = projectChatArchive(chat.getSnapshot())!;
  const session = archive.sessions[0]!;
  const mixed = {
    ...archive,
    sessions: [
      {
        ...session,
        messages: [
          ...session.messages,
          {
            ...session.messages[0]!,
            id: 'legacy-unsupported',
            paymentMethod: 'obsolete-method',
          },
        ],
      },
    ],
  };
  const io = files();
  await io.write(JSON.stringify(mixed));
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  assert.equal(loaded.available, true);
  const persisted = await io.read();
  assert.doesNotMatch(persisted ?? '', /obsolete-method/);
  const rewritten = parseChatArchive(JSON.parse(persisted ?? ''));
  assert.equal(rewritten?.sessions[0]?.pinned, true);
  assert.equal(rewritten?.sessions[0]?.id, session.id);
  assert.equal(
    rewritten?.sessions[0]?.messages.length,
    session.messages.length,
  );
  await store.close();
});

void test('an oversized archive counts unsupported messages before sanitizing them', async () => {
  const archive = projectChatArchive(conversation().getSnapshot())!;
  const session = archive.sessions[0]!;
  const obsolete = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => ({
      ...session.messages[0]!,
      id: `${prefix}-${index}`,
      paymentMethod: 'obsolete-method',
    }));
  const firstMessages = [
    ...session.messages,
    ...obsolete('first-legacy', 2500),
  ];
  const secondMessages = obsolete('second-legacy', 2500);
  const oversized = {
    ...archive,
    sessions: [
      { ...session, messages: firstMessages },
      { ...session, id: 'second', messages: secondMessages },
    ],
  };
  assert.equal(
    firstMessages.length + secondMessages.length > CHAT_STORAGE.MAX_MESSAGES,
    true,
  );
  assert.equal(session.messages.length < CHAT_STORAGE.MAX_MESSAGES, true);
  assert.equal(parseChatArchive(oversized), null);
  const bytes = JSON.stringify(oversized);
  const io = files();
  await io.write(bytes);
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  assert.equal(loaded.available, false);
  assert.equal(await io.read(), bytes);
  await store.close();
});

void test('a corrupt archive is left untouched when it cannot be loaded', async () => {
  const bytes = JSON.stringify({ activeId: 'x', sessions: 'not-an-array' });
  const io = files();
  await io.write(bytes);
  const store = new ChatArchiveStore(io);
  const loaded = await store.load();
  assert.equal(loaded.available, false);
  assert.equal(await io.read(), bytes);
  await store.close();
});
