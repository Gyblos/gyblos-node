import { fileLinks, fileText } from './file-text';

const RECENT_CHARACTERS = 24;
const TAG_CHARACTERS = 4;
const DESTINATION_LINES = 2;
const WORD_END = /[ \t\n\r\f]/u;
const TAG_START = /<[a-z!/?]$/iu;
const RAW_TAG_START = /<(?:scr|sty)$/iu;
const TAG_WITH_VALUES = /[=:&"'\\]/u;
const LINK_START = /(?:\/\/|www\.|&#[\dx]|&(?:colon|sol|period);)$/iu;
const FILE_LINK_START = /https?:$/iu;
const DATABASE_START =
  /(?<![\w+.-])(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/$/iu;
const TAGS = { CLOSED: 0, OPEN: 1, WITH_VALUES: 2 } as const;

export interface LinkTracker {
  pass(text: string): void;
  inside(): boolean;
  inFile(): boolean;
}

export function linkTracker(editor: boolean): LinkTracker {
  const file = fileText();
  const quoted = fileLinks();
  let recent = '';
  let word = '';
  let wordLinks = false;
  let destinationLines = 0;
  let tag: (typeof TAGS)[keyof typeof TAGS] = TAGS.CLOSED;
  const passTag = (character: string) => {
    if (tag === TAGS.CLOSED && TAG_START.test(recent)) tag = TAGS.OPEN;
    else if (tag === TAGS.OPEN && character === '>') tag = TAGS.CLOSED;
    else if (
      tag === TAGS.OPEN &&
      (TAG_WITH_VALUES.test(character) || RAW_TAG_START.test(recent))
    )
      tag = TAGS.WITH_VALUES;
  };
  const passWord = (character: string, inFile: boolean) => {
    if (WORD_END.test(character)) {
      wordLinks = false;
      word = '';
    } else if (character !== '\\')
      word = (word + character).slice(-RECENT_CHARACTERS);
    if (
      (LINK_START.test(word) && !DATABASE_START.test(word)) ||
      (inFile && FILE_LINK_START.test(word))
    )
      wordLinks = true;
  };
  const passCharacter = (character: string) => {
    const inFile = editor && file.inside();
    if (editor) file.pass(character);
    recent = (recent + character).slice(-TAG_CHARACTERS);
    passWord(character, inFile);
    if (editor) quoted.pass(character, wordLinks);
    if (!inFile && (recent.endsWith('](') || recent.endsWith(']:')))
      destinationLines = DESTINATION_LINES;
    if (character === '\n' && destinationLines > 0) destinationLines -= 1;
    if (!inFile) passTag(character);
  };
  return {
    pass(text) {
      for (const character of text) passCharacter(character);
    },
    inside: () =>
      wordLinks ||
      quoted.inside() ||
      destinationLines > 0 ||
      tag !== TAGS.CLOSED,
    inFile: () => editor && file.inside(),
  };
}
