// Contextual buyer navigation uses no browser history, services or persistence.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  back,
  createNavigation,
  forward,
  historyShortcut,
  navigate,
  navigationSlideDirection,
  resolveWorkspaceShortcut,
  UI_VIEW,
} from '@gyblos/desktop/navigation-state';
import {
  BILLING_TABS,
  MAIN_NAV,
  SLIDE_DIRECTION,
} from '@gyblos/desktop/ui-constants';

void test('history shortcuts preserve editing and open dialog keyboard behavior', () => {
  const event = {
    key: 'ArrowLeft',
    altKey: true,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    defaultPrevented: false,
  };
  assert.equal(historyShortcut(event, false), 'ArrowLeft');
  assert.equal(historyShortcut(event, true), null);
  assert.equal(historyShortcut({ ...event, key: 'ArrowRight' }, true), null);
  assert.equal(historyShortcut({ ...event, ctrlKey: true }, false), null);
  assert.equal(historyShortcut({ ...event, altKey: false }, false), null);
  assert.equal(historyShortcut({ ...event, shiftKey: true }, false), null);
  assert.equal(
    historyShortcut({ ...event, defaultPrevented: true }, false),
    null,
  );
});

void test('a contextual journey can return through Payments and Chat', () => {
  const chat = createNavigation();
  assert.equal(chat.current, UI_VIEW.CHAT);
  const payments = navigate(chat, UI_VIEW.PAYMENTS);
  const agents = navigate(payments, UI_VIEW.CONNECT);
  assert.equal(back(agents).current, UI_VIEW.PAYMENTS);
  assert.equal(back(back(agents)).current, UI_VIEW.CHAT);
  assert.deepEqual(forward(forward(back(back(agents)))), agents);
  assert.equal(back(chat), chat);
});

void test('new destinations clear forward history and repeated destinations are inert', () => {
  const chat = createNavigation();
  const payments = navigate(chat, UI_VIEW.PAYMENTS);
  assert.equal(navigate(payments, UI_VIEW.PAYMENTS), payments);
  const models = navigate(back(payments), UI_VIEW.MODELS);
  assert.deepEqual(models.future, []);
  assert.equal(forward(models), models);
  assert.equal(back(models).current, UI_VIEW.CHAT);
});

void test('primary navigation keeps the previous screen available for Back', () => {
  const payments = navigate(createNavigation(), UI_VIEW.PAYMENTS);
  const models = navigate(payments, UI_VIEW.MODELS);
  assert.equal(back(models).current, UI_VIEW.PAYMENTS);
});

void test('revisiting a route preserves chronological visits instead of discarding them', () => {
  const payments = navigate(createNavigation(), UI_VIEW.PAYMENTS);
  const chat = navigate(payments, UI_VIEW.CHAT);
  assert.equal(back(chat).current, UI_VIEW.PAYMENTS);
});
void test('billing keeps overview, channels, history and limits; usage is its own screen', () => {
  assert.deepEqual(
    BILLING_TABS.map((tab) => [tab.id, tab.label]),
    [
      ['overview', 'Overview'],
      ['channels', 'Channels'],
      ['history', 'History'],
      ['limits', 'Limits'],
    ],
  );
});

const context = {
  editing: false,
  dialogOpen: false,
  view: UI_VIEW.CHAT,
  chatBusy: false,
  navigation: MAIN_NAV,
};
const plainKey = {
  key: '',
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  defaultPrevented: false,
};
const controlKey = { ...plainKey, ctrlKey: true };

void test('workspace slide direction follows screen order, not visit order', () => {
  assert.equal(
    navigationSlideDirection(UI_VIEW.CHAT, UI_VIEW.PAYMENTS),
    SLIDE_DIRECTION.FORWARD,
  );
  assert.equal(
    navigationSlideDirection(UI_VIEW.SETTINGS, UI_VIEW.PAYMENTS),
    SLIDE_DIRECTION.BACKWARD,
  );
  assert.equal(
    navigationSlideDirection(UI_VIEW.CHAT, UI_VIEW.CHAT),
    SLIDE_DIRECTION.BACKWARD,
  );
});

void test('workspace Back and Forward respect editing, dialogs and prior key handling', () => {
  const backKey = { ...plainKey, altKey: true, key: 'ArrowLeft' };
  const forwardKey = { ...backKey, key: 'ArrowRight' };
  assert.deepEqual(resolveWorkspaceShortcut(backKey, context), {
    history: 'ArrowLeft',
  });
  assert.deepEqual(resolveWorkspaceShortcut(forwardKey, context), {
    history: 'ArrowRight',
  });
  assert.equal(
    resolveWorkspaceShortcut(backKey, { ...context, editing: true }),
    null,
  );
  assert.equal(
    resolveWorkspaceShortcut(forwardKey, { ...context, dialogOpen: true }),
    null,
  );
  assert.equal(
    resolveWorkspaceShortcut(backKey, {
      ...context,
      chatBusy: true,
      dialogOpen: true,
    }),
    null,
  );
  assert.equal(
    resolveWorkspaceShortcut({ ...backKey, defaultPrevented: true }, context),
    null,
  );
});

void test('workspace command shortcuts respect modifiers and dialogs without blocking editing contexts', () => {
  assert.deepEqual(
    resolveWorkspaceShortcut(
      { ...controlKey, key: 'B' },
      { ...context, editing: true },
    ),
    { toggleSidebar: true },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut({ ...plainKey, metaKey: true, key: 'k' }, context),
    { openQuickActions: true },
  );
  assert.equal(
    resolveWorkspaceShortcut({ ...plainKey, key: 'k' }, context),
    null,
  );
  assert.equal(
    resolveWorkspaceShortcut(
      { ...controlKey, altKey: true, key: 'b' },
      context,
    ),
    null,
  );
  assert.equal(
    resolveWorkspaceShortcut(
      { ...controlKey, key: 'k' },
      { ...context, dialogOpen: true },
    ),
    null,
  );
  assert.equal(
    resolveWorkspaceShortcut({ ...controlKey, key: 'x' }, context),
    null,
  );
});

void test('New Chat is handled only on Chat and only when it is not busy', () => {
  const event = { ...controlKey, key: 'n' };
  assert.deepEqual(resolveWorkspaceShortcut(event, context), { newChat: true });
  assert.equal(
    resolveWorkspaceShortcut(event, { ...context, view: UI_VIEW.MODELS }),
    null,
  );
  assert.equal(
    resolveWorkspaceShortcut(event, { ...context, chatBusy: true }),
    null,
  );
});

void test('numbered workspace shortcuts index the current navigation and reject missing slots', () => {
  assert.deepEqual(
    resolveWorkspaceShortcut({ ...controlKey, key: '1' }, context),
    { destination: UI_VIEW.CONNECT },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut({ ...controlKey, key: '6' }, context),
    { destination: UI_VIEW.TOOLS },
  );
  for (const key of ['0', '7', '9', '10']) {
    assert.equal(
      resolveWorkspaceShortcut({ ...controlKey, key }, context),
      null,
    );
  }
  assert.equal(
    resolveWorkspaceShortcut(
      { ...controlKey, key: '1' },
      { ...context, navigation: [] },
    ),
    null,
  );
});
