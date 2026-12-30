import { linkTracker } from './link-tracker';
import type { PersonalStream } from './personal-data';
import { SECRET_PLACEHOLDER } from './secret-constants';
import type { Rewrite } from './secret-json';
import { SECRET_NAME } from './secret-spans';

const { prefix: PREFIX, hexCharacters: HEX } = SECRET_PLACEHOLDER;
const PLACEHOLDER = new RegExp(SECRET_NAME, 'gu');
const JOINS = /^\w$/u;
const JSON_START = /^\s*(?:```json\s*)?(?:\{\s*"|\[\s*["{[])/u;
const START_CHARACTERS = 200;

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
  remember: (name: string, secret: string) => void,
  active: () => boolean,
  editor: boolean,
): PersonalStream {
  let pending = '';
  let last = '';
  let start = '';
  const links = linkTracker(editor);
  const pass = (text: string) => {
    links.pass(text);
    start += text.slice(0, START_CHARACTERS - start.length);
    last = text.at(-1) ?? last;
  };
  const returned = (name: string, next: string) => {
    if (links.inside()) return name;
    if (links.inFile()) return restored(name);
    if (JOINS.test(last) || JOINS.test(next)) return name;
    const secret = restored(name);
    if (!JSON_START.test(start)) return secret;
    const escaped = JSON.stringify(secret).slice(1, -1);
    if (escaped !== secret) remember(name, escaped);
    return escaped;
  };
  const settle = (text: string, next = '') => {
    let shown = '';
    let at = 0;
    for (const { 0: name, index } of text.matchAll(PLACEHOLDER)) {
      const before = text.slice(at, index);
      pass(before);
      at = index + name.length;
      shown += before + returned(name, text.charAt(at) || next);
      pass(name);
    }
    pass(text.slice(at));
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
