import { DECLARED_ESTIMATE, LOOP_SEARCH, TEXT_TOKENS } from './constants';
import { WORD_PIECES } from './word-pieces';

const PART =
  /(?<blanks> +|\t+|\n+)|(?<word>[A-Z]?[a-z]+|[А-ЯЁ]?[а-яё]+|[A-Z]+|[А-ЯЁ]+)|(?<han>[一-鿿]+)|(?<kana>[ぁ-ヿ])|(?<accented>[à-ÿ])|(?<digit>(?=[؀-๿])\p{Nd})|(?<other>[Ͱ-Ͽ֐-ۿऀ-૿஀-ൿ฀-๿Ḁ-ỿ가-힣])|[^]/gu;
const LOOP = /([^]{1,32}?)\1{2,}/gu;
const ARABIC = /[\u0600-ۿ]/;
const HEBREW = /[֐-׿]/;
const DEVANAGARI = /[ऀ-ॿ]/;
const BENGALI_TAMIL = /[ঀ-৿஀-௿Ḁ-ỿ]/;
const INDIC = /[਀-૿ఀ-ൿ]/;
const BLANK = /\s/;
const AFTER_BLANK = /[!-/:-~А-яЁё]/;
const JOINING = /[._/('"\-\t]/;
const CAPITAL = /^[A-ZА-ЯЁ]/;
const LATIN_CAPITALS = /^[A-Z]{2}/;
const CYRILLIC_CAPITALS = /^[А-ЯЁ]{2}/;
const DIGIT = /\d/;
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

const letterTokens = (letter: string, known: number) =>
  WORD_PIECES.has(letter) ? known : bytes(letter);

function longestPiece(word: string) {
  if (CYRILLIC_CAPITALS.test(word)) return 1;
  return LATIN_CAPITALS.test(word)
    ? TEXT_TOKENS.capitalLetters
    : TEXT_TOKENS.pieceLetters;
}
function* wordTokens(word: string, before: string) {
  const letters = word.toLowerCase();
  const longest = longestPiece(word);
  const capitals = LATIN_CAPITALS.test(word);
  const known = capitals ? TEXT_TOKENS.capitalPieceTokens : 1;
  const joined = capitals
    ? TEXT_TOKENS.capitalsPerToken
    : TEXT_TOKENS.joinedLettersPerToken;
  let credible = JOINING.test(before) ? TEXT_TOKENS.joinTokens : 0;
  let ceiling = credible;
  if (CAPITAL.test(word)) {
    credible += 1;
    ceiling +=
      word < 'А'
        ? TEXT_TOKENS.capitalTokens
        : TEXT_TOKENS.cyrillicCapitalTokens;
  }
  let pause: number = TEXT_TOKENS.stepLetters;
  for (let at = 0; at < letters.length;) {
    let end = Math.min(letters.length, at + longest);
    while (end > at + 1 && !WORD_PIECES.has(letters.slice(at, end))) end--;
    const piece = letters.slice(at, end);
    const tokens = piece.length === 1 ? letterTokens(piece, known) : known;
    credible +=
      piece === letters ? tokens : tokens * TEXT_TOKENS.splitPieceTokens;
    ceiling +=
      piece === letters ? tokens : Math.max(tokens, piece.length / joined);
    at = end;
    if (at >= pause) {
      pause += TEXT_TOKENS.stepLetters;
      yield;
    }
  }
  return { credible, ceiling };
}
function hanTokens(letters: string, before: string) {
  let tokens = before === ' ' ? TEXT_TOKENS.hanJoinTokens : 0;
  for (const letter of letters)
    tokens += letterTokens(letter, TEXT_TOKENS.hanTokens);
  return tokens;
}
function blankTokens(blanks: string, after: string) {
  if (blanks === ' ' && AFTER_BLANK.test(after)) return 0;
  const joined = blanks.length > 1 && DIGIT.test(after) ? 1 : 0;
  if (blanks.startsWith('\n') && blanks.length > 1)
    return (
      joined +
      TEXT_TOKENS.linesTokens +
      blanks.length / TEXT_TOKENS.newlinesPerToken
    );
  return joined + Math.max(1, blanks.length / TEXT_TOKENS.blanksPerToken);
}
function otherLetterTokens(letter: string) {
  if (ARABIC.test(letter)) return TEXT_TOKENS.arabicTokens;
  if (HEBREW.test(letter)) return TEXT_TOKENS.hebrewTokens;
  if (DEVANAGARI.test(letter)) return TEXT_TOKENS.devanagariTokens;
  if (BENGALI_TAMIL.test(letter)) return TEXT_TOKENS.bengaliTamilTokens;
  return INDIC.test(letter) ? TEXT_TOKENS.indicTokens : TEXT_TOKENS.otherTokens;
}
function partTokens({ 0: part, groups = {}, index, input }: RegExpExecArray) {
  const { blanks, han } = groups;
  const before = input[index - 1] ?? '';
  if (blanks) return blankTokens(blanks, input[index + blanks.length] ?? '');
  return han ? hanTokens(han, before) : bytes(part);
}

const letterBefore = ({ input, index }: RegExpExecArray) =>
  input[index - 1] ?? '';

function countPart(part: RegExpExecArray) {
  const { digit, other, kana, accented } = part.groups ?? {};
  const before = letterBefore(part);
  if (kana || accented) {
    const apart = BLANK.test(before) ? 1 : 0;
    return {
      credible: apart + (kana ? TEXT_TOKENS.kanaTokens : 1),
      ceiling: apart + TEXT_TOKENS.rareLetterTokens,
    };
  }
  if (digit)
    return { credible: TEXT_TOKENS.otherDigitTokens, ceiling: bytes(digit) };
  if (other)
    return { credible: otherLetterTokens(other), ceiling: bytes(other) };
  const tokens = partTokens(part);
  return { credible: tokens, ceiling: tokens };
}

function* composedText(text: string) {
  let composed = '';
  for (let at = 0; at < text.length; at += TEXT_TOKENS.composedLetters) {
    composed += text
      .slice(at, at + TEXT_TOKENS.composedLetters)
      .normalize('NFC');
    yield;
  }
  return composed;
}

function* countText(text: string) {
  const counted = { credible: 0, ceiling: 0 };
  let pause: number = TEXT_TOKENS.stepLetters;
  for (const part of text.matchAll(PART)) {
    const word = part.groups?.word;
    const { credible, ceiling } = word
      ? yield* wordTokens(word, letterBefore(part))
      : countPart(part);
    counted.credible += credible;
    counted.ceiling += ceiling;
    if (part.index >= pause) {
      pause = part.index + TEXT_TOKENS.stepLetters;
      yield;
    }
  }
  return counted;
}

const insidePair = (text: string, at: number) =>
  /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(at - 1, at + 1));

export function* loopsOf(text: string) {
  const { windowLetters, longestStart, leastRepeats } = LOOP_SEARCH;
  const search = new RegExp(LOOP);
  for (let from = 0; from < text.length;) {
    const end = from + windowLetters;
    const next = insidePair(text, end) ? end + 1 : end;
    const window = text.slice(from, next + longestStart);
    let read = 0;
    while (from + read < next) {
      search.lastIndex = read;
      const found = search.exec(window);
      if (!found || from + found.index >= next) break;
      const start = from + found.index;
      const period = found[1]!;
      let stop = start + period.length * leastRepeats;
      for (let steps = 1; text.startsWith(period, stop); steps++) {
        stop += period.length;
        if (steps % windowLetters === 0) yield '';
      }
      read = stop - from;
      yield text.slice(start, stop);
    }
    from = Math.max(next, from + read);
    yield '';
  }
}

function* loopedTokens(text: string) {
  let extra = 0;
  for (const loop of loopsOf(text)) {
    if (loop.length < TEXT_TOKENS.loopLetters) {
      yield;
      continue;
    }
    const { credible, ceiling } = yield* countText(loop);
    extra += ceiling * (1 + TEXT_TOKENS.ceilingShare) - credible;
  }
  return extra;
}

export function* textTokenSteps(received: string) {
  const composed = yield* composedText(received);
  const text = bytes(composed) > bytes(received) ? composed : received;
  const size = bytes(text);
  const { credible, ceiling } = yield* countText(text);
  const most = ceiling * (1 + TEXT_TOKENS.ceilingShare);
  const within = (tokens: number) =>
    Math.min(
      size,
      Math.ceil(Math.max(tokens, size / DECLARED_ESTIMATE.bytesPerToken)),
    );
  const looped = yield* loopedTokens(text);
  const believed = within(Math.min(most, credible + looped));
  return {
    likely: within(believed - TEXT_TOKENS.looseShare * (size - believed)),
    credible: believed,
    ceiling: within(most),
  };
}

export function textTokenBounds(received: string) {
  const steps = textTokenSteps(received);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}
