import assert from 'node:assert/strict';
import test from 'node:test';

import { MessageText } from '@gyblos/desktop/message-text';

import { renderMarkup } from './support/desktop-markup';

const render = (text: string) => renderMarkup(MessageText({ text }));
const NOTE = /<span class="link-target"> \(evil\.example\)<\/span>/;

void test('a file name in a link label is not treated as a host when the link names that file', () => {
  for (const label of ['README.md', 'server.ts']) {
    const url = `https://github.com/gyblos/x/blob/main/${label}`;
    assert.doesNotMatch(render(`[${label}](${url})`), /link-target/, label);
  }
});

void test('a label whose top-level domain looks like a file extension still names its host', () => {
  for (const label of [
    'paypal.zip',
    'example.md',
    'login.sh',
    'gyblos.py',
    'gyblos.rs',
    'gyblos.go',
    'example.swift',
    'example.log',
  ]) {
    assert.match(render(`[${label}](https://evil.example/)`), NOTE, label);
  }
  assert.match(
    render('[docs.gyblos.com](https://evil.example/docs.gyblos.com)'),
    NOTE,
  );
});

void test('invisible and combining characters inside a host label do not hide the target', () => {
  for (const label of [
    'gyblos\u200B.com',
    'gyblos\u00AD.com',
    'gyblos\u2060.com',
    'gyblos\uFEFF.com',
    'gyblos\u200D.com',
    'gyblos\u0335.com',
  ]) {
    assert.match(render(`[${label}](https://evil.example/)`), NOTE, label);
  }
});

void test('a link to a trailing-dot IPv4 loopback form is text, not a link', () => {
  for (const url of [
    'http://127.1../',
    'http://127.0.1../',
    'http://2130706433../',
    'http://0x7f.1../',
    'http://0177.0.0.1../',
  ]) {
    const html = render(`[Local](${url})`);
    assert.doesNotMatch(html, /<a /, url);
    assert.match(html, />Local</, url);
  }
});
