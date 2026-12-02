import type { StreamTokenCounter } from '@gyblos/protocol/engine';

const alphanumeric = (char: string) =>
  (char >= 'a' && char <= 'z') ||
  (char >= 'A' && char <= 'Z') ||
  (char >= '0' && char <= '9');

export function qwenStreamCounter(
  countTokens: (text: string) => number,
): StreamTokenCounter {
  let certifiedTokens = 0;
  let certifiedCharacters = 0;
  let scanned = 1;
  return {
    count(text: string): number {
      let boundary = -1;
      while (scanned < text.length) {
        if (alphanumeric(text[scanned - 1]!) && text[scanned] === ' ')
          boundary = scanned;
        scanned++;
      }
      if (boundary > certifiedCharacters) {
        certifiedTokens += countTokens(
          text.slice(certifiedCharacters, boundary),
        );
        certifiedCharacters = boundary;
      }
      if (text.length < certifiedCharacters) return countTokens(text);
      return certifiedTokens + countTokens(text.slice(certifiedCharacters));
    },
  };
}
