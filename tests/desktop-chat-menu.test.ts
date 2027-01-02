import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatController } from '@gyblos/desktop/chat-controller';

void test('a chat that is not open can be pinned, renamed and deleted while the open chat stays open', () => {
  const chat = new ChatController('first', () => 123);
  chat.newChat('second');
  const find = (id: string) =>
    chat.getSnapshot().sessions.find((item) => item.id === id);
  chat.pinChat('first', true);
  assert.equal(find('first')?.pinned, true);
  chat.pinChat('first', false);
  assert.equal(find('first')?.pinned, undefined);
  chat.renameChat('first', 'Renamed');
  assert.equal(find('first')?.title, 'Renamed');
  assert.equal(chat.getSnapshot().activeId, 'second');
  chat.deleteChat('first', 'replacement');
  assert.equal(find('first'), undefined);
  assert.equal(chat.getSnapshot().activeId, 'second');
});

void test('pin, rename and delete leave the chats alone when the id is unknown', () => {
  const chat = new ChatController('first', () => 123);
  const before = chat.getSnapshot();
  chat.pinChat('missing', true);
  chat.renameChat('missing', 'Renamed');
  chat.deleteChat('missing', 'replacement');
  assert.equal(chat.getSnapshot(), before);
});
