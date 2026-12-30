const RECENT_CHARACTERS = 4;
const DESTINATION_LINES = 2;
const WORD_END = /[ \t\n\r\f]/u;
const TAG_START = /<[a-z!/?]$/iu;
const RAW_TAG_START = /<(?:scr|sty)$/iu;
const TAG_WITH_VALUES = /[=:&"'\\]/u;
const TAGS = { CLOSED: 0, OPEN: 1, WITH_VALUES: 2 } as const;

export interface LinkTracker {
  pass(text: string): void;
  inside(): boolean;
}

export function linkTracker(): LinkTracker {
  let recent = '';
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
  const passCharacter = (character: string) => {
    recent = (recent + character).slice(-RECENT_CHARACTERS);
    if (WORD_END.test(character)) wordLinks = false;
    if (recent.endsWith('//') || recent.toLowerCase() === 'www.')
      wordLinks = true;
    if (recent.endsWith('](') || recent.endsWith(']:'))
      destinationLines = DESTINATION_LINES;
    if (character === '\n' && destinationLines > 0) destinationLines -= 1;
    passTag(character);
  };
  return {
    pass(text) {
      for (const character of text) passCharacter(character);
    },
    inside: () => wordLinks || destinationLines > 0 || tag !== TAGS.CLOSED,
  };
}
