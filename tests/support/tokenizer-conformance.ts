import assert from 'node:assert/strict';

import type { ChatMessage } from '@gyblos/protocol/chat';

export interface TokenizerConformanceCase {
  name: string;
  messages: readonly ChatMessage[];
  rendered: string;
  inputTokens: number;
  profileAccepted?: boolean;
  profileError?: string;
}

function expectedError(text: string) {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

export function assertTokenizerConformance(
  cases: readonly TokenizerConformanceCase[],
  checks: {
    render?: (messages: readonly ChatMessage[]) => string;
    count?: (messages: readonly ChatMessage[]) => number;
  },
) {
  const render = checks.render;
  const count = checks.count;
  for (const item of cases) {
    if (typeof item.profileAccepted !== 'boolean')
      throw new Error('Conformance case has no profile acceptance.');
    if (!item.profileAccepted) {
      if (!item.profileError)
        throw new Error('Negative conformance case has no expected error.');
      const expected = expectedError(item.profileError);
      if (render)
        assert.throws(() => render(item.messages), expected, item.name);
      if (count) assert.throws(() => count(item.messages), expected, item.name);
      continue;
    }
    if (render) assert.equal(render(item.messages), item.rendered, item.name);
    if (count) assert.equal(count(item.messages), item.inputTokens, item.name);
  }
}

export interface ControlSegment {
  text: string;
  controlToken: boolean;
}

export interface ControlSegmentConformanceCase
  extends Omit<TokenizerConformanceCase, 'rendered'> {
  segments: readonly (ControlSegment & { tokens: number })[];
}

export function assertControlSegmentConformance(
  cases: readonly ControlSegmentConformanceCase[],
  checks: {
    render?: (
      messages: readonly ChatMessage[],
    ) => readonly ControlSegment[];
    count?: (messages: readonly ChatMessage[]) => number;
  },
) {
  const render = checks.render;
  const count = checks.count;
  for (const item of cases) {
    if (typeof item.profileAccepted !== 'boolean')
      throw new Error('Conformance case has no profile acceptance.');
    if (!item.profileAccepted) {
      if (!item.profileError)
        throw new Error('Negative conformance case has no expected error.');
      const expected = expectedError(item.profileError);
      if (render)
        assert.throws(() => render(item.messages), expected, item.name);
      if (count) assert.throws(() => count(item.messages), expected, item.name);
      continue;
    }
    assert.equal(
      item.segments.reduce((total, segment) => total + segment.tokens, 0),
      item.inputTokens,
      item.name,
    );
    if (render)
      assert.deepEqual(
        render(item.messages),
        item.segments.map(({ text, controlToken }) => ({ text, controlToken })),
        item.name,
      );
    if (count) assert.equal(count(item.messages), item.inputTokens, item.name);
  }
}
