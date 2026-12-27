// Opt-in certified-prefix checks exercise the actual hash-pinned tokenizer with public temporary artifacts.
import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { test } from 'node:test';

import { modelTokenizer } from '@gyblos/node/artifacts';

const artifactHome = process.env.GYBLOS_TEST_TOKENIZER_HOME;
async function tokenizer() {
  assert.ok(
    artifactHome &&
      /^\/(private\/)?tmp\/gyb-paid-chat-tokenizer-[^/]+$/.test(artifactHome),
  );
  const home = await realpath(artifactHome);
  assert.match(home, /^\/(private\/)?tmp\/gyb-paid-chat-tokenizer-[^/]+$/);
  return modelTokenizer({ GYBLOS_HOME: home });
}
const options = {
  skip: !artifactHome && 'Owned temporary public tokenizer artifacts required',
};

void test(
  'stable billing never signs the larger count of an unfinished BPE prefix',
  options,
  async () => {
    const meter = await tokenizer();
    const stablePrefix = meter.stablePrefix;
    assert.ok(stablePrefix);
    assert.equal(meter.count('internationa'), 3);
    assert.equal(meter.count('internationalization'), 2);
    assert.deepEqual(stablePrefix('internationa'), {
      characters: 0,
      tokens: 0,
    });
    assert.deepEqual(stablePrefix('internationalization '), {
      characters: 20,
      tokens: 2,
    });
  },
);
void test(
  'stable billing observes but does not count the guard space',
  options,
  async () => {
    const meter = await tokenizer();
    const stablePrefix = meter.stablePrefix;
    assert.ok(stablePrefix);
    for (const text of [
      'a ',
      'hello world ',
      "we're safe ",
      'a\u0301 b ',
      '\u1100\u1161 a ',
    ]) {
      const stable = stablePrefix(text);
      assert.equal(stable.characters, text.length - 1);
      assert.equal(
        stable.tokens,
        meter.count(text.slice(0, stable.characters)),
      );
      for (const suffix of [
        'a',
        '\u0301',
        "'re",
        '<|im_start|>',
        '\n',
        '你好',
      ]) {
        assert.ok(stable.tokens <= meter.count(text + suffix));
      }
    }
  },
);
void test(
  'an already complete added token and unbroken output need no intermediate bill',
  options,
  async () => {
    const meter = await tokenizer();
    const stablePrefix = meter.stablePrefix;
    assert.ok(stablePrefix);
    assert.equal(meter.count('<|im_start'), 4);
    assert.equal(meter.count('<|im_start|>'), 1);
    for (const text of [
      '<|im_start',
      'abcdefghijklmnopqrstuvwxyz'.repeat(30),
      '你好世界',
    ]) {
      assert.deepEqual(stablePrefix(text), { characters: 0, tokens: 0 });
    }
  },
);
void test(
  'large engine fragments choose the earliest certified frontier reaching the target',
  options,
  async () => {
    const meter = await tokenizer();
    const stablePrefix = meter.stablePrefix;
    assert.ok(stablePrefix);
    const text = 'one two three four five six seven eight nine ten ';
    const frontier = stablePrefix(text, 3);
    assert.ok(frontier.characters > 0 && frontier.characters < text.length - 1);
    assert.ok(frontier.tokens >= 3);
    assert.equal(text[frontier.characters], ' ');
    for (let i = 0; i + 1 < frontier.characters; i++) {
      if (/[A-Za-z0-9]/.test(text[i]!) && text[i + 1] === ' ')
        assert.ok(meter.count(text.slice(0, i + 1)) < 3);
    }
  },
);
void test(
  'checkpoint trackers exactly match stateless frontiers across fragmented edge cases',
  options,
  async () => {
    const meter = await tokenizer();
    const factory = meter.stablePrefixTracker;
    assert.ok(factory);
    const stablePrefix = meter.stablePrefix;
    assert.ok(stablePrefix);
    for (const pieces of [
      ['a ', 'b ', 'c '],
      ['internationa', 'lization ', 'next '],
      ['a', '\u0301 ', 'x ', 'y '],
      ['\u0061', '\u0301 ', 'x ', 'y '],
      ['<|im_start', '|> alpha ', 'beta '],
      ['</think', '> alpha ', 'beta '],
      ['🙂', ' alpha ', 'beta '],
      ['x', '\u0301', ' ', 'alpha '],
      ["we'", 're safe ', 'done '],
    ]) {
      const tracker = factory();
      assert.ok(tracker);
      let text = '';
      for (const piece of pieces) {
        text += piece;
        for (const target of [undefined, 0, 1, 2, 3, 7, 31, 64, 1000])
          assert.deepEqual(
            tracker.stablePrefix(text, target),
            stablePrefix(text, target),
          );
      }
    }
  },
);

void test(
  'target-only checkpoint trackers exactly match real stateless frontier searches',
  options,
  async () => {
    const meter = await tokenizer();
    const factory = meter.stablePrefixTracker;
    assert.ok(factory);
    const stablePrefix = meter.stablePrefix;
    assert.ok(stablePrefix);
    const tracker = factory();
    assert.ok(tracker);
    let text = '';
    for (const piece of [
      'internationa',
      'lization ',
      'alpha ',
      'á ',
      '<|im_start',
      '|> ',
      'x1',
      '999 ',
      'omega ',
    ]) {
      text += piece;
      for (const target of [0, 1, 2, 3, 7, 31, 64, 1000])
        assert.deepEqual(
          tracker.stablePrefix(text, target),
          stablePrefix(text, target),
        );
    }
  },
);

void test(
  'checkpoint trackers stay exact through coherent truncation and divergent restart',
  options,
  async () => {
    const meter = await tokenizer();
    const factory = meter.stablePrefixTracker;
    assert.ok(factory);
    const stablePrefix = meter.stablePrefix;
    assert.ok(stablePrefix);
    const tracker = factory();
    assert.ok(tracker);
    for (const text of [
      'alpha beta gamma delta ',
      'alpha ',
      'alpha beta ',
      'alpha beta gamma delta ',
      'alpha x ',
      'alpha x gamma ',
      'abcdef',
      'abcdef alpha ',
    ])
      for (const target of [undefined, 1, 2, 3, 1000])
        assert.deepEqual(
          tracker.stablePrefix(text, target),
          stablePrefix(text, target),
        );
  },
);
void test(
  'checkpoint trackers exactly match a large fragmented checkpoint stream',
  options,
  async () => {
    const meter = await tokenizer();
    const factory = meter.stablePrefixTracker;
    assert.ok(factory);
    const stablePrefix = meter.stablePrefix;
    assert.ok(stablePrefix);
    const tracker = factory();
    assert.ok(tracker);
    const vocabulary = [
      'the',
      'quick',
      'brown',
      'fox',
      'jumps',
      'over',
      'a',
      'careful',
      'system',
      'and',
      'answers',
      'questions',
      'clearly',
    ];
    let text = '';
    for (let block = 0; block < 128; block++) {
      for (let index = 0; index < 64; index++)
        text += `${vocabulary[(block * 64 + index) % vocabulary.length]} `;
      for (const target of [undefined, block * 64 + 1, block * 64 + 64])
        assert.deepEqual(
          tracker.stablePrefix(text, target),
          stablePrefix(text, target),
        );
    }
    assert.equal(text.length > 49000, true);
  },
);
