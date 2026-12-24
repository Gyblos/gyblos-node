import { TEXT_TOKENS } from './constants';
import { WORD_PIECES } from './word-pieces';

const PART =
  /(?<blanks> +|\t+|\n+|\r+)|(?<word>[A-Z]?[a-z]+|[А-ЯЁ]?[а-яё]+|[A-Z]+|[А-ЯЁ]+)|(?<han>[一-鿿]+)|(?<kana>[ぁ-ヿ])|(?<accented>[à-ÿ])|(?<other>[Ͱ-Ͽ֐-ۿऀ-෿฀-๿Ḁ-ỿ가-힣])|[^]/gu;
const LOOP = /([^]{1,32}?)\1{2,}/gu;
const ARABIC = /[\u0600-ۿ]/;
const HEBREW = /[֐-׿]/;
const DEVANAGARI = /[ऀ-ॿ]/;
const INDIC = /[ऀ-෿Ḁ-ỿ]/;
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
function wordTokens(word: string, before: string) {
  const letters = word.toLowerCase();
  const longest = longestPiece(word);
  const known = LATIN_CAPITALS.test(word) ? TEXT_TOKENS.capitalPieceTokens : 1;
  let credible = JOINING.test(before) ? TEXT_TOKENS.joinTokens : 0;
  let ceiling = credible;
  if (CAPITAL.test(word)) {
    credible += 1;
    ceiling += TEXT_TOKENS.capitalTokens;
  }
  for (let at = 0; at < letters.length;) {
    let end = Math.min(letters.length, at + longest);
    while (end > at + 1 && !WORD_PIECES.has(letters.slice(at, end))) end--;
    const piece = letters.slice(at, end);
    const tokens = piece.length === 1 ? letterTokens(piece, known) : known;
    credible +=
      piece === letters ? tokens : tokens * TEXT_TOKENS.splitPieceTokens;
    ceiling +=
      piece === letters
        ? tokens
        : Math.max(tokens, piece.length / TEXT_TOKENS.joinedLettersPerToken);
    at = end;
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
  const least =
    blanks.startsWith('\n') && blanks.length > 1 ? TEXT_TOKENS.linesTokens : 1;
  const joined = blanks.length > 1 && DIGIT.test(after) ? 1 : 0;
  return joined + Math.max(least, blanks.length / TEXT_TOKENS.blanksPerToken);
}
function otherLetterTokens(letter: string) {
  if (ARABIC.test(letter)) return TEXT_TOKENS.arabicTokens;
  if (HEBREW.test(letter)) return TEXT_TOKENS.hebrewTokens;
  if (DEVANAGARI.test(letter)) return TEXT_TOKENS.devanagariTokens;
  return INDIC.test(letter) ? TEXT_TOKENS.indicTokens : TEXT_TOKENS.otherTokens;
}
function partTokens({ 0: part, groups = {}, index, input }: RegExpExecArray) {
  const { blanks, han, kana, accented } = groups;
  const before = input[index - 1] ?? '';
  if (blanks) return blankTokens(blanks, input[index + blanks.length] ?? '');
  if (han) return hanTokens(han, before);
  if (!kana && !accented) return bytes(part);
  return (kana ? TEXT_TOKENS.kanaTokens : 1) + (BLANK.test(before) ? 1 : 0);
}

function countPart(part: RegExpExecArray) {
  const { word, other } = part.groups ?? {};
  if (word) return wordTokens(word, part.input[part.index - 1] ?? '');
  if (other)
    return { credible: otherLetterTokens(other), ceiling: bytes(other) };
  const tokens = partTokens(part);
  return { credible: tokens, ceiling: tokens };
}

function countText(text: string) {
  const counted = { credible: 0, ceiling: 0 };
  for (const part of text.matchAll(PART)) {
    const { credible, ceiling } = countPart(part);
    counted.credible += credible;
    counted.ceiling += ceiling;
  }
  return counted;
}
function loopedTokens(text: string) {
  let extra = 0;
  for (const [loop] of text.matchAll(LOOP)) {
    if (loop.length < TEXT_TOKENS.loopLetters) continue;
    const { credible, ceiling } = countText(loop);
    extra += ceiling * (1 + TEXT_TOKENS.ceilingShare) - credible;
  }
  return extra;
}

export function textTokenBounds(text: string) {
  const size = bytes(text);
  const { credible, ceiling } = countText(text);
  const most = ceiling * (1 + TEXT_TOKENS.ceilingShare);
  const within = (tokens: number) =>
    Math.min(
      size,
      Math.ceil(Math.max(tokens, size / TEXT_TOKENS.bytesPerToken)),
    );
  return {
    credible: within(Math.min(most, credible + loopedTokens(text))),
    ceiling: within(most),
  };
}
