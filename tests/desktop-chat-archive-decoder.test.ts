import assert from 'node:assert/strict';
import { test } from 'node:test';

import { projectChatArchive } from '@gyblos/desktop/chat-archive-model';
import type { ChatSnapshot } from '@gyblos/desktop/chat-state';

import {
  acceptFullCacheState,
  archiveDecoderDifferential,
  archiveDecoderMessage,
  archiveDecoderSession,
  assertSameDecoderCache,
  replaceArchiveMessage,
  updateArchiveSession,
} from './support/chat-archive-decoder-fixture';
import { archiveSave } from './support/chat-archive-fixture';

function messageList(prefix: string, count: number) {
  return Array.from({ length: count }, (_value, index) =>
    archiveDecoderMessage(
      `${prefix}-${index}`,
      `${prefix} text ${index}`,
      index % 2 ? 'assistant' : 'user',
    ),
  );
}
function sharedFixture() {
  const shared = archiveDecoderMessage(
    'shared-assistant',
    'shared é🙂',
    'assistant',
  );
  const first = archiveDecoderSession('c0', [...messageList('c0', 10), shared]);
  const second = archiveDecoderSession('c1', [...messageList('c1', 5), shared]);
  const snapshot: ChatSnapshot = {
    activeId: 'c0',
    sessions: [first, second],
  };
  return { shared, snapshot };
}
function swapFirstTwo(snapshot: ChatSnapshot): ChatSnapshot {
  const session = snapshot.sessions[0];
  assert.ok(session);
  const messages = [...session.messages];
  const first = messages[0];
  assert.ok(first);
  messages[0] = messages[1]!;
  messages[1] = first;
  return updateArchiveSession(snapshot, 0, { messages });
}
function withoutShared(snapshot: ChatSnapshot): ChatSnapshot {
  return {
    ...snapshot,
    sessions: snapshot.sessions.map((session) => ({
      ...session,
      messages: session.messages.filter(
        (message) => message.id !== 'shared-assistant',
      ),
    })),
  };
}
function compressedMessages(value: unknown): unknown[] {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  assert.ok('messages' in value);
  assert.ok(Array.isArray(value.messages));
  return value.messages;
}
function compressedCacheKey(value: unknown) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  assert.ok('cacheKey' in value && typeof value.cacheKey === 'string');
  return value.cacheKey;
}

void test('decoder cache accounting matches full accounting across positional and structural saves', () => {
  const { shared, snapshot } = sharedFixture();
  const harness = archiveDecoderDifferential(snapshot);
  harness.apply('initial', snapshot);
  harness.apply(
    'streaming positional edit',
    replaceArchiveMessage(snapshot, 0, 9, { text: 'c0 text 9 partial' }),
  );
  harness.apply(
    'draft metadata edit',
    updateArchiveSession(harness.snapshot(), 0, { draft: 'draft text' }),
  );
  harness.apply(
    'title metadata edit',
    updateArchiveSession(harness.snapshot(), 0, { title: 'renamed' }),
  );
  harness.apply(
    'pin metadata edit',
    updateArchiveSession(harness.snapshot(), 0, { pinned: true }),
  );
  let bothMetadata = updateArchiveSession(harness.snapshot(), 0, {
    draft: 'both zero',
  });
  bothMetadata = updateArchiveSession(bothMetadata, 1, {
    draft: 'both one',
  });
  harness.apply('two positional conversations in one save', bothMetadata);
  const replacementShared = {
    ...shared,
    text: 'shared replacement',
  };
  harness.apply('shared positional replacement in two conversations', {
    ...harness.snapshot(),
    sessions: harness.snapshot().sessions.map((session) => ({
      ...session,
      messages: session.messages.map((message) =>
        message.id === shared.id ? replacementShared : message,
      ),
    })),
  });
  let next = replaceArchiveMessage(harness.snapshot(), 0, 0, {
    text: 'multi zero',
  });
  next = replaceArchiveMessage(next, 0, 3, { text: 'multi three' });
  next = replaceArchiveMessage(next, 0, 7, { text: 'multi seven' });
  harness.apply('multi-position edits', next);
  const copied: ChatSnapshot = {
    ...harness.snapshot(),
    sessions: harness.snapshot().sessions.map((session) => ({
      ...session,
      messages: session.messages.map((message) => ({ ...message })),
    })),
  };
  const unchanged = harness.apply('archive-equivalent object copies', copied);
  assert.equal(unchanged.encoded.changed, false);
  harness.apply('small reorder', swapFirstTwo(harness.snapshot()));
  const reversed = updateArchiveSession(harness.snapshot(), 0, {
    messages: [...harness.snapshot().sessions[0]!.messages].reverse(),
  });
  harness.apply('large reorder fallback', reversed);
  const insertedMessage = archiveDecoderMessage(
    'inserted-user',
    'inserted question',
  );
  const inserted = updateArchiveSession(harness.snapshot(), 0, {
    messages: [...harness.snapshot().sessions[0]!.messages, insertedMessage],
  });
  harness.apply('insertion fallback', inserted);
  const deleted = updateArchiveSession(harness.snapshot(), 0, {
    messages: harness
      .snapshot()
      .sessions[0]!.messages.filter(
        (message) => message.id !== insertedMessage.id,
      ),
  });
  harness.apply('deletion fallback', deleted);
  const withoutBothShared = withoutShared(harness.snapshot());
  harness.apply('shared eviction from both conversations', withoutBothShared);
  const restoreShared = {
    ...harness.snapshot(),
    sessions: harness.snapshot().sessions.map((session) => ({
      ...session,
      messages: [...session.messages, shared],
    })),
  };
  harness.apply('shared restoration in both conversations', restoreShared);
  const deletedConversation = structuredClone(harness.snapshot().sessions[0]!);
  harness.apply('conversation eviction', {
    activeId: 'c1',
    sessions: [harness.snapshot().sessions[1]!],
  });
  harness.apply('conversation restoration', {
    activeId: deletedConversation.id,
    sessions: [deletedConversation, harness.snapshot().sessions[0]!],
  });
  let seed = 42;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let iteration = 0; iteration < 160; iteration++) {
    const choice = Math.floor(random() * 10);
    const current = harness.snapshot();
    if (choice < 7) {
      const index = Math.floor(random() * 8);
      harness.apply(
        `random positional ${iteration}`,
        replaceArchiveMessage(current, 0, index, {
          text: `random ${iteration}`,
        }),
      );
    } else if (choice === 7) {
      const firstIndex = Math.floor(random() * 8);
      const secondIndex = Math.floor(random() * 8);
      let edited = replaceArchiveMessage(current, 0, firstIndex, {
        text: `random first ${iteration}`,
      });
      edited = replaceArchiveMessage(edited, 0, secondIndex, {
        text: `random second ${iteration}`,
      });
      harness.apply(`random multi-position ${iteration}`, edited);
    } else if (choice === 8) {
      harness.apply(
        `random draft ${iteration}`,
        updateArchiveSession(current, 0, { draft: `draft ${iteration}` }),
      );
    } else {
      harness.apply(
        `random pin ${iteration}`,
        updateArchiveSession(current, 0, {
          pinned: iteration % 4 === 1 ? true : undefined,
        }),
      );
    }
  }
  for (let iteration = 0; iteration < 100; iteration++) {
    const current = harness.snapshot();
    const session = current.sessions[0]!;
    const choice = Math.floor(random() * 20);
    const editable = session.messages
      .map((message, index) => ({ id: message.id, index }))
      .filter((message) => message.id !== 'shared-assistant');
    if (choice < 10 && editable.length) {
      const index = editable[Math.floor(random() * editable.length)]!.index;
      harness.apply(
        `structural random positional ${iteration}`,
        replaceArchiveMessage(current, 0, index, {
          text: `structural random ${iteration}`,
        }),
      );
    } else if (choice === 10) {
      harness.apply(
        `structural random draft ${iteration}`,
        updateArchiveSession(current, 0, { draft: `structural ${iteration}` }),
      );
    } else if (choice === 11) {
      harness.apply(
        `structural random title ${iteration}`,
        updateArchiveSession(current, 0, { title: `structural ${iteration}` }),
      );
    } else if (choice === 12) {
      harness.apply(
        `structural random pin ${iteration}`,
        updateArchiveSession(current, 0, {
          pinned: iteration % 4 === 0 ? true : undefined,
        }),
      );
    } else if (choice < 15 && session.messages.length > 1) {
      const messages = [...session.messages];
      const left = Math.floor(random() * messages.length);
      const right = Math.floor(random() * messages.length);
      const value = messages[left]!;
      messages[left] = messages[right]!;
      messages[right] = value;
      harness.apply(
        `structural random swap ${iteration}`,
        updateArchiveSession(current, 0, { messages }),
      );
    } else if (choice < 18) {
      const at = Math.floor(random() * (session.messages.length + 1));
      const inserted = archiveDecoderMessage(
        `structural-insert-${iteration}`,
        `structural insert ${iteration}`,
      );
      harness.apply(
        `structural random insertion ${iteration}`,
        updateArchiveSession(current, 0, {
          messages: [
            ...session.messages.slice(0, at),
            inserted,
            ...session.messages.slice(at),
          ],
        }),
      );
    } else if (choice === 18 && session.messages.length > 1) {
      const index = Math.floor(random() * session.messages.length);
      harness.apply(
        `structural random deletion ${iteration}`,
        updateArchiveSession(current, 0, {
          messages: session.messages.filter(
            (_message, messageIndex) => messageIndex !== index,
          ),
        }),
      );
    } else {
      harness.apply(
        `structural random reverse ${iteration}`,
        updateArchiveSession(current, 0, {
          messages: [...session.messages].reverse(),
        }),
      );
    }
  }
});

void test('unsupported payment messages are skipped with exact cache accounting', () => {
  const { snapshot } = sharedFixture();
  const harness = archiveDecoderDifferential(snapshot);
  harness.apply('initial', snapshot);
  const unsupported = JSON.parse(JSON.stringify(harness.snapshot()));
  unsupported.sessions[0].messages[0].paymentMethod = 'future-method';
  harness.apply('unsupported message skipped', unsupported);
  const restored = JSON.parse(JSON.stringify(snapshot));
  harness.apply('supported restoration', restored);
});

void test('reset rejects stale compressed references and accepts a full replacement', () => {
  const { snapshot } = sharedFixture();
  const harness = archiveDecoderDifferential(snapshot);
  harness.apply('initial', snapshot);
  harness.apply(
    'compressed positional save',
    replaceArchiveMessage(snapshot, 0, 0, { text: 'before reset' }),
  );
  const compressed = harness.lastEncoded();
  assert.ok(compressed);
  harness.reset();
  assert.equal(
    harness.decoder.decode(structuredClone(compressed.request)),
    null,
  );
  assertSameDecoderCache(
    harness.decoder,
    harness.expected,
    'reset cache empty',
  );
  const archive = projectChatArchive(harness.snapshot());
  assert.ok(archive);
  const request = archiveSave(harness.generation(), 1, archive);
  const decoded = harness.decoder.decode(request);
  assert.ok(decoded);
  harness.decoder.accept(decoded);
  acceptFullCacheState(harness.expected, decoded);
  assertSameDecoderCache(harness.decoder, harness.expected, 'full replacement');
});

void test('malformed compressed saves leave cache unchanged and recovery stays exact', () => {
  const { snapshot } = sharedFixture();
  const harness = archiveDecoderDifferential(snapshot);
  harness.apply('initial', snapshot);
  const initial = harness.lastEncoded();
  assert.ok(initial);
  const unknown = structuredClone(initial.request);
  unknown.archive.sessions[0] = { cacheKey: 'missing-reference' };
  assert.equal(harness.decoder.decode(unknown), null);
  assertSameDecoderCache(
    harness.decoder,
    harness.expected,
    'unknown reference',
  );
  const duplicate = structuredClone(initial.request);
  const duplicateSession = duplicate.archive.sessions[0];
  assert.ok(duplicateSession && 'value' in duplicateSession);
  const duplicateMessages = compressedMessages(duplicateSession.value);
  duplicateMessages[1] = { cacheKey: compressedCacheKey(duplicateMessages[0]) };
  assert.equal(harness.decoder.decode(duplicate), null);
  assertSameDecoderCache(
    harness.decoder,
    harness.expected,
    'duplicate reference',
  );
  const redefined = structuredClone(initial.request);
  const redefinedSession = redefined.archive.sessions[0];
  assert.ok(redefinedSession && 'value' in redefinedSession);
  const redefinedMessages = compressedMessages(redefinedSession.value);
  redefinedMessages[0] = {
    cacheKey: compressedCacheKey(redefinedMessages[0]),
    value: { ...archiveDecoderMessage('c0-0', 'redefined') },
  };
  assert.equal(harness.decoder.decode(redefined), null);
  assertSameDecoderCache(harness.decoder, harness.expected, 'redefined key');
  harness.apply(
    'valid positional recovery',
    replaceArchiveMessage(harness.snapshot(), 0, 0, { text: 'recovered' }),
  );
});
