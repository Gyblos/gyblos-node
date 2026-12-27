import type { StablePrefixTracker } from '@gyblos/protocol/engine';

import { MODEL_LIMITS } from './constants';
import { qwenStablePrefix } from './stable-prefix';

const alphanumeric = (char: string) =>
  (char >= 'a' && char <= 'z') ||
  (char >= 'A' && char <= 'Z') ||
  (char >= '0' && char <= '9');
interface CheckpointState {
  text: string;
  scanned: number;
  anchorCharacters: number;
  anchorTokens: number;
  incomplete: boolean;
  boundaries: number[];
  tokensAt: (number | undefined)[];
}
function reset(state: CheckpointState, next: string) {
  state.text = next;
  state.scanned = 1;
  state.anchorCharacters = 0;
  state.anchorTokens = 0;
  state.incomplete = false;
  state.boundaries.length = 0;
  state.tokensAt.length = 0;
}
function scan(state: CheckpointState) {
  while (state.scanned < state.text.length) {
    if (
      alphanumeric(state.text[state.scanned - 1]!) &&
      state.text[state.scanned] === ' '
    ) {
      const boundary = state.scanned;
      if (boundary > (state.boundaries.at(-1) ?? 0)) {
        state.boundaries.push(boundary);
        state.tokensAt.push(undefined);
      }
    }
    state.scanned++;
  }
}
function observe(state: CheckpointState, next: string) {
  if (next === state.text) return;
  const coherent =
    next.length < state.text.length
      ? state.text.startsWith(next)
      : next.startsWith(state.text);
  if (!coherent) reset(state, next);
  else if (next.length > state.text.length) state.text = next;
  else return;
  scan(state);
}
function validBoundaries(state: CheckpointState, next: string) {
  let low = 0;
  let high = state.boundaries.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (state.boundaries[middle]! < next.length) low = middle + 1;
    else high = middle;
  }
  return low;
}
function certifyThrough(
  state: CheckpointState,
  count: (text: string) => number,
  limit: number,
) {
  for (let index = 0; index < limit; index++) {
    if (state.tokensAt[index] !== undefined) continue;
    const boundary = state.boundaries[index]!;
    const previous = index ? state.tokensAt[index - 1] : 0;
    state.tokensAt[index] =
      previous === undefined
        ? count(state.text.slice(0, boundary))
        : previous +
          count(
            state.text.slice(
              index ? state.boundaries[index - 1]! : 0,
              boundary,
            ),
          );
    if (boundary >= state.anchorCharacters) {
      state.anchorCharacters = boundary;
      state.anchorTokens = state.tokensAt[index]!;
    }
  }
}
function untargeted(
  state: CheckpointState,
  count: (text: string) => number,
  valid: number,
) {
  const index = valid - 1;
  const boundary = state.boundaries[index]!;
  if (state.tokensAt[index] === undefined) {
    if (boundary < state.anchorCharacters) {
      state.tokensAt[index] = count(state.text.slice(0, boundary));
    } else {
      state.anchorTokens += count(
        state.text.slice(state.anchorCharacters, boundary),
      );
      state.anchorCharacters = boundary;
      state.tokensAt[index] = state.anchorTokens;
      if (index && state.tokensAt[index - 1] === undefined)
        state.incomplete = true;
    }
  }
  return { characters: boundary, tokens: state.tokensAt[index]! };
}
export function qwenStablePrefixTracker(
  count: (text: string) => number,
): StablePrefixTracker {
  const state: CheckpointState = {
    text: '',
    scanned: 1,
    anchorCharacters: 0,
    anchorTokens: 0,
    incomplete: false,
    boundaries: [],
    tokensAt: [],
  };
  return {
    stablePrefix(next, targetTokens) {
      if (
        next.length > MODEL_LIMITS.maxOutputCharacters ||
        (targetTokens !== undefined &&
          (!Number.isSafeInteger(targetTokens) || targetTokens < 0))
      )
        throw new RangeError('Invalid stable prefix bounds.');
      observe(state, next);
      const valid = validBoundaries(state, next);
      if (!valid) return { characters: 0, tokens: 0 };
      if (targetTokens === undefined) return untargeted(state, count, valid);
      if (state.incomplete) return qwenStablePrefix(count, next, targetTokens);
      certifyThrough(state, count, valid);
      let low = 0;
      let high = valid - 1;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (state.tokensAt[middle]! >= targetTokens) high = middle;
        else low = middle + 1;
      }
      return {
        characters: state.boundaries[low]!,
        tokens: state.tokensAt[low]!,
      };
    },
  };
}
