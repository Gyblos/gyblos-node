const BY_NAME = [
  /(?<![\w-])(?:pkill|killall)(?![\w-])/,
  /\btaskkill\b.*\/im\b/i,
  /\bstop-process\b.*-name\b/i,
  /\bfuser\b.*\s-\w*k/,
  /\bkill\b[^;&|]*(?:\$\(|`)[^)`]*\b(?:pgrep|pidof|ps|lsof)\b/,
  /\bxargs\b.*\bkill\b/,
  /\bkill\s+-\S+\s+-1(?!\d)/,
];

export function killsByName(text: string): number[] {
  return text
    .split('\n')
    .flatMap((line, index) =>
      BY_NAME.some((pattern) => pattern.test(line)) ? [index + 1] : [],
    );
}
