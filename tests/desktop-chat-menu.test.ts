import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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

void test('each chat row is a wrapper with its own conversation menu and a pin mark beside the open-chat button', async () => {
  const history = await readFile(
    'apps/desktop/src/ui/ConversationHistory.tsx',
    'utf8',
  );
  assert.doesNotMatch(history, /className="ui-nav-row preview-chat-row"/);
  assert.match(history, /className="preview-chat-row"/);
  assert.match(history, /<ConversationRowMenu/);
  assert.match(history, /className="preview-chat-pinned"/);
  assert.match(history, /aria-label="Pinned"/);
});

void test('the conversation menu is 200px wide and the title bar draws no edge line', async () => {
  const css = await readFile('apps/desktop/src/ui/desktop-design.css', 'utf8');
  assert.match(
    css,
    /html \.app\.desktop-frame \.preview-conversation-panel \{\s*--seller-menu-width: 200px;/,
  );
  assert.match(
    css,
    /html \.app\.desktop-frame > \.ui-window-chrome \{\s*border-bottom: 0;\s*background: var\(--pk-rail\);\s*\}/,
  );
  assert.match(
    css,
    /html \.app\.desktop-frame \.preview-chat-more \{\s*position: absolute;/,
  );
});

void test('the lab keeps no copy of the product chat menu and title bar rules', async () => {
  const preview = await readFile(
    'lab/tools/desktop-preview/preview.css',
    'utf8',
  );
  assert.doesNotMatch(preview, /\.preview-chat-more \{/);
  assert.doesNotMatch(preview, /\.preview-chat-pinned \{/);
  assert.doesNotMatch(preview, /\.preview-conversation-panel \{/);
  assert.doesNotMatch(
    preview,
    /\.app\.desktop-frame\.desktop-frame > \.ui-window-chrome \{/,
  );
});

void test('pin, rename and delete leave the chats alone when the id is unknown', () => {
  const chat = new ChatController('first', () => 123);
  const before = chat.getSnapshot();
  chat.pinChat('missing', true);
  chat.renameChat('missing', 'Renamed');
  chat.deleteChat('missing', 'replacement');
  assert.equal(chat.getSnapshot(), before);
});
