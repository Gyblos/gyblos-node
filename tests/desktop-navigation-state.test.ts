// Contextual buyer navigation uses no browser history, services or persistence.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  back,
  createNavigation,
  forward,
  historyShortcut,
  navigate,
  UI_VIEW,
} from '@gyblos/desktop/navigation-state';
import { BILLING_TABS } from '@gyblos/desktop/ui-constants';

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
  assert.equal(createNavigation().current, UI_VIEW.KEYS);
  const chat = navigate(createNavigation(), UI_VIEW.CHAT);
  const payments = navigate(chat, UI_VIEW.PAYMENTS);
  const agents = navigate(payments, UI_VIEW.CONNECT);
  assert.equal(back(agents).current, UI_VIEW.PAYMENTS);
  assert.equal(back(back(agents)).current, UI_VIEW.CHAT);
  assert.deepEqual(forward(forward(back(back(agents)))), agents);
  assert.equal(back(back(chat)).current, UI_VIEW.KEYS);
});

void test('new destinations clear forward history and repeated destinations are inert', () => {
  const chat = navigate(createNavigation(), UI_VIEW.CHAT);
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
