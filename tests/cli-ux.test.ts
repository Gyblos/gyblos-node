import assert from 'node:assert/strict';
import test from 'node:test';

import { createUx } from '@gyblos/node-app/cli-ux';

void test('ux title renders with diamond symbol in TTY mode', () => {
  const ux = createUx({ isTTY: true });
  const result = ux.title('Gyblos Buyer');
  assert.ok(result.includes('Gyblos Buyer'));
  assert.ok(result.includes('◆'));
});

void test('ux title renders plain text when not TTY', () => {
  const ux = createUx({ isTTY: false });
  const result = ux.title('Gyblos Buyer');
  assert.ok(result.includes('Gyblos Buyer'));
  assert.ok(!result.includes('◆'));
  assert.ok(!result.includes('\u001b['));
});

void test('ux title renders plain text in json mode even when TTY', () => {
  const ux = createUx({ isTTY: true, json: true });
  const result = ux.title('Gyblos Buyer');
  assert.ok(result.includes('Gyblos Buyer'));
  assert.ok(!result.includes('\u001b['));
});

void test('ux success renders check symbol in TTY mode', () => {
  const ux = createUx({ isTTY: true });
  const result = ux.success('Done');
  assert.ok(result.includes('Done'));
  assert.ok(result.includes('✓'));
});

void test('ux success renders plain text when not TTY', () => {
  const ux = createUx({ isTTY: false });
  const result = ux.success('Done');
  assert.ok(result.includes('Done'));
  assert.ok(!result.includes('✓'));
  assert.ok(!result.includes('\u001b['));
});

void test('ux error renders cross symbol in TTY mode', () => {
  const ux = createUx({ isTTY: true });
  const result = ux.error('Failed');
  assert.ok(result.includes('Failed'));
  assert.ok(result.includes('✗'));
});

void test('ux error renders plain text when not TTY', () => {
  const ux = createUx({ isTTY: false });
  const result = ux.error('Failed');
  assert.ok(result.includes('Failed'));
  assert.ok(!result.includes('✗'));
  assert.ok(!result.includes('\u001b['));
});

void test('ux warning renders warning symbol in TTY mode', () => {
  const ux = createUx({ isTTY: true });
  const result = ux.warning('Careful');
  assert.ok(result.includes('Careful'));
  assert.ok(result.includes('⚠'));
});

void test('ux info renders diamond symbol in TTY mode', () => {
  const ux = createUx({ isTTY: true });
  const result = ux.info('Loading');
  assert.ok(result.includes('Loading'));
  assert.ok(result.includes('◇'));
});

void test('ux step renders progress indicator in TTY mode', () => {
  const ux = createUx({ isTTY: true });
  const result = ux.step(1, 3, 'Checking setup');
  assert.ok(result.includes('Checking setup'));
  assert.ok(result.includes('1'));
  assert.ok(result.includes('3'));
});

void test('ux step renders plain text when not TTY', () => {
  const ux = createUx({ isTTY: false });
  const result = ux.step(1, 3, 'Checking setup');
  assert.ok(result.includes('Checking setup'));
  assert.ok(!result.includes('\u001b['));
});

void test('ux box draws unicode box in TTY mode', () => {
  const ux = createUx({ isTTY: true });
  const result = ux.box(['Hello', 'World']);
  assert.ok(result.includes('Hello'));
  assert.ok(result.includes('World'));
  assert.ok(result.includes('┌'));
  assert.ok(result.includes('└'));
  assert.ok(result.includes('│'));
});

void test('ux box renders plain lines when not TTY', () => {
  const ux = createUx({ isTTY: false });
  const result = ux.box(['Hello', 'World']);
  assert.ok(result.includes('Hello'));
  assert.ok(result.includes('World'));
  assert.ok(!result.includes('┌'));
  assert.ok(!result.includes('│'));
});

void test('ux divider renders line in TTY mode', () => {
  const ux = createUx({ isTTY: true });
  const result = ux.divider();
  assert.ok(result.length > 0);
  assert.ok(result.includes('─'));
});

void test('ux divider renders empty or plain when not TTY', () => {
  const ux = createUx({ isTTY: false });
  const result = ux.divider();
  assert.ok(!result.includes('\u001b['));
});

void test('ux keyValue aligns key and value in TTY mode', () => {
  const ux = createUx({ isTTY: true });
  const result = ux.keyValue('Base URL', 'http://localhost:4031/v1');
  assert.ok(result.includes('Base URL'));
  assert.ok(result.includes('http://localhost:4031/v1'));
});

void test('ux keyValue renders plain text when not TTY', () => {
  const ux = createUx({ isTTY: false });
  const result = ux.keyValue('Base URL', 'http://localhost:4031/v1');
  assert.ok(result.includes('Base URL'));
  assert.ok(result.includes('http://localhost:4031/v1'));
  assert.ok(!result.includes('\u001b['));
});

void test('ux dim renders dimmed text in TTY mode', () => {
  const ux = createUx({ isTTY: true });
  const result = ux.dim('secondary text');
  assert.ok(result.includes('secondary text'));
});

void test('ux dim renders plain text when not TTY', () => {
  const ux = createUx({ isTTY: false });
  const result = ux.dim('secondary text');
  assert.ok(result.includes('secondary text'));
  assert.ok(!result.includes('\u001b['));
});

void test('ux bold renders bold text in TTY mode', () => {
  const ux = createUx({ isTTY: true });
  const result = ux.bold('important');
  assert.ok(result.includes('important'));
});

void test('ux bold renders plain text when not TTY', () => {
  const ux = createUx({ isTTY: false });
  const result = ux.bold('important');
  assert.ok(result.includes('important'));
  assert.ok(!result.includes('\u001b['));
});

void test('ux defaults to non-TTY when isTTY is not specified', () => {
  const ux = createUx();
  const result = ux.title('Test');
  assert.ok(!result.includes('\u001b['));
});
