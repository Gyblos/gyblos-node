import { linkTracker } from './link-tracker';
import type { PersonalStream } from './personal-data';
import { SECRET_PLACEHOLDER } from './secret-constants';
import type { Rewrite } from './secret-json';
import { SECRET_NAME } from './secret-spans';

const { prefix: PREFIX, hexCharacters: HEX } = SECRET_PLACEHOLDER;
const PLACEHOLDER = new RegExp(SECRET_NAME, 'gu');
const JOINS = /^\w$/u;

function heldLength(text: string): number {
  const longest = Math.min(text.length, PREFIX.length + HEX);
  for (let length = longest; length > 0; length -= 1) {
    const tail = text.slice(-length);
    if (
      PREFIX.startsWith(tail) ||
      (tail.startsWith(PREFIX) &&
        /^[0-9a-f]*$/u.test(tail.slice(PREFIX.length)))
    )
      return length;
  }
  return 0;
}

export function secretStream(
  restored: Rewrite,
  active: () => boolean,
): PersonalStream {
  let pending = '';
  let last = '';
  const links = linkTracker();
  const settle = (text: string, next = '') => {
    let shown = '';
    let at = 0;
    for (const { 0: name, index } of text.matchAll(PLACEHOLDER)) {
      const before = text.slice(at, index);
      links.pass(before);
      const end = index + name.length;
      const joined =
        JOINS.test(text.charAt(index - 1) || last) ||
        JOINS.test(text.charAt(end) || next);
      shown += before + (joined || links.inside() ? name : restored(name));
      links.pass(name);
      at = end;
    }
    links.pass(text.slice(at));
    last = text.at(-1) ?? last;
    return shown + text.slice(at);
  };
  return {
    next(fragment) {
      if (!active()) return fragment;
      pending += fragment;
      const ready = pending.length - heldLength(pending);
      const shown = settle(pending.slice(0, ready), pending.charAt(ready));
      pending = pending.slice(ready);
      return shown;
    },
    flush() {
      const shown = settle(pending);
      pending = '';
      return shown;
    },
  };
}
