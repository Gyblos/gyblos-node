const LINE_CHARACTERS = 80;
const MARK_CHARACTERS = 10;
const FENCE = /^(?:(`{3,})[^`]*|(~{3,}).*)$/u;
const FILE_TAG = /<(content|diff)>$/u;
const EDITOR_FORMATS = [
  '<<<<<<< SEARCH',
  '*file listing*',
  '`diff -U0`',
  '<write_to_file>',
] as const;

export const editsFromText = (system: string) =>
  EDITOR_FORMATS.some((format) => system.includes(format));

export function fileText() {
  let line = '';
  let recent = '';
  let cut = false;
  let end: RegExp | undefined;
  let fenced = false;
  const passLine = () => {
    const [, ticks, tildes] = (!cut && FENCE.exec(line)) || [];
    const fence = ticks ?? tildes;
    if (end === undefined && fence) {
      end = new RegExp(
        `^ {0,3}${fence.charAt(0)}{${fence.length},}[ \\t]*$`,
        'u',
      );
      fenced = true;
    } else if (fenced && !cut && end?.test(line)) {
      end = undefined;
      fenced = false;
    }
    line = '';
    cut = false;
  };
  return {
    pass(character: string) {
      recent = (recent + character).slice(-MARK_CHARACTERS);
      if (character === '\n') passLine();
      else if (line.length < LINE_CHARACTERS) line += character;
      else cut = true;
      const [, name] = FILE_TAG.exec(recent) ?? [];
      if (end === undefined && name) end = new RegExp(`</${name}>$`, 'u');
      else if (!fenced && end?.test(recent)) end = undefined;
    },
    inside: () => end !== undefined,
  };
}

export function fileLinks() {
  let opened = '';
  let previous = '';
  let joined = false;
  let blank = true;
  let end = '';
  let wasLinked = false;
  const passQuote = (character: string) => {
    opened = opened === character && previous !== '=' ? '' : character;
    blank = true;
  };
  return {
    pass(character: string, linked: boolean) {
      if (end === character || (end === '>' && character === '\n')) end = '';
      const apostrophe = character === "'" && joined && opened !== "'";
      if (character === '"' || (character === "'" && !apostrophe))
        passQuote(character);
      else if (character === '<') {
        opened = '>';
        blank = true;
      } else if (character === opened) opened = '';
      else if (/\S/u.test(character)) blank = false;
      else if (character === '\n' && !blank) opened = '';
      if (linked && !wasLinked && !end) end = opened;
      wasLinked = linked;
      joined = /\w/u.test(character);
      if (/\S/u.test(character)) previous = character;
    },
    inside: () => end !== '',
  };
}
