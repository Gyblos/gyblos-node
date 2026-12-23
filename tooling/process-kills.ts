const BY_NAME = [
  /(?<![\w-])(?:pkill|killall)(?![\w-])/,
  /\btaskkill\b.*\/im\b/i,
  /\bkill\b[^;&|]*(?:\$\(|`)\s*(?:pgrep|pidof)\b/,
  /\b(?:pgrep|pidof)\b.*\|\s*xargs\b.*\bkill\b/,
];

export function killsByName(text: string): number[] {
  return text
    .split('\n')
    .flatMap((line, index) =>
      BY_NAME.some((pattern) => pattern.test(line)) ? [index + 1] : [],
    );
}
