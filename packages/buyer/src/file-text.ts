const LINE_CHARACTERS = 80;
const MARK_CHARACTERS = 10;
const FENCE = /^(`{3,})[^`]*$/u;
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
  let end: RegExp | undefined;
  let fenced = false;
  const passLine = () => {
    const [, fence] = FENCE.exec(line) ?? [];
    if (end === undefined && fence) {
      end = new RegExp(`^ {0,3}\`{${fence.length},}\\s*$`, 'u');
      fenced = true;
    } else if (fenced && end?.test(line)) {
      end = undefined;
      fenced = false;
    }
    line = '';
  };
  return {
    pass(character: string): boolean {
      const wasInside = end !== undefined;
      recent = (recent + character).slice(-MARK_CHARACTERS);
      if (character === '\n') passLine();
      else if (line.length < LINE_CHARACTERS) line += character;
      const [, name] = FILE_TAG.exec(recent) ?? [];
      if (end === undefined && name) end = new RegExp(`</${name}>$`, 'u');
      else if (!fenced && end?.test(recent)) end = undefined;
      return wasInside || end !== undefined;
    },
    inside: () => end !== undefined,
  };
}
