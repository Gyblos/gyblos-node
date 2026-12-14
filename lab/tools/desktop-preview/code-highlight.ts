import {
  CODE_TOKEN,
  CODE_LANGUAGE as SHIPPED_LANGUAGE,
  fenceLanguage as shippedFenceLanguage,
  highlightCode as shippedHighlight,
  codeLanguageLabel as shippedLabel,
  type CodeToken,
} from '@gyblos/desktop/code-highlight';

export * from '@gyblos/desktop/code-highlight';

export const CODE_LANGUAGE = {
  ...SHIPPED_LANGUAGE,
  PYTHON: 'python',
} as const;
export type CodeLanguage = (typeof CODE_LANGUAGE)[keyof typeof CODE_LANGUAGE];

type Rule = [RegExp, CodeToken['kind']];

const PYTHON_STRING = String.raw`"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'`;
const PYTHON_RULES: Rule[] = [
  [/#[^\n]*/y, CODE_TOKEN.COMMENT],
  [new RegExp(PYTHON_STRING, 'y'), CODE_TOKEN.STRING],
  [
    /\b(?:def|class|return|import|from|as|with|if|elif|else|for|while|in|not|and|or|is|lambda|try|except|finally|raise|pass|yield|async|await)\b/y,
    CODE_TOKEN.KEYWORD,
  ],
  [/\b(?:True|False|None)\b/y, CODE_TOKEN.LITERAL],
  [/(?<![\w.])\d+(?:\.\d+)?(?![\w.])/y, CODE_TOKEN.NUMBER],
];

function highlightPython(code: string) {
  const tokens: CodeToken[] = [];
  let plain = '';
  let index = 0;
  while (index < code.length) {
    let matched: CodeToken | undefined;
    for (const [pattern, kind] of PYTHON_RULES) {
      pattern.lastIndex = index;
      const found = pattern.exec(code);
      if (found?.[0]) {
        matched = { text: found[0], kind };
        break;
      }
    }
    if (!matched) {
      const word = /[A-Za-z0-9_$]+|[\s\S]/y;
      word.lastIndex = index;
      const text = word.exec(code)?.[0] ?? code[index] ?? '';
      plain += text;
      index += text.length;
      continue;
    }
    if (plain) tokens.push({ text: plain });
    plain = '';
    tokens.push(matched);
    index += matched.text.length;
  }
  if (plain) tokens.push({ text: plain });
  return tokens;
}

export function highlightCode(code: string, language: CodeLanguage) {
  return language === CODE_LANGUAGE.PYTHON
    ? highlightPython(code)
    : shippedHighlight(code, language);
}

export function codeLanguageLabel(language: CodeLanguage) {
  return language === CODE_LANGUAGE.PYTHON ? 'Python' : shippedLabel(language);
}

const PYTHON_FENCES = new Set(['python', 'py']);

export function fenceLanguage(fence: string): CodeLanguage {
  const name = /^```\s*([\w-]*)/.exec(fence)?.[1]?.toLowerCase() ?? '';
  return PYTHON_FENCES.has(name)
    ? CODE_LANGUAGE.PYTHON
    : shippedFenceLanguage(fence);
}
