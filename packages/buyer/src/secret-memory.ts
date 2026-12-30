import { SECRET_LIMITS } from './secret-constants';
import { patternGroups } from './secret-spans';
import { isRepeatable } from './secret-values';

interface GivenPatterns {
  readonly inAnswers: readonly RegExp[];
  readonly elsewhere: readonly RegExp[];
}

const patterns = (sources: readonly string[]) =>
  sources.map((source) => new RegExp(source, 'gu'));

export interface SecretMemory {
  add(secret: string): void;
  has(secret: string): boolean;
  patterns(): GivenPatterns;
}

export function secretMemory(): SecretMemory {
  const given = new Set<string>();
  let current: GivenPatterns | undefined;
  return {
    add(secret) {
      if (secret.length > SECRET_LIMITS.givenCharacters) return;
      if (!given.delete(secret)) current = undefined;
      given.add(secret);
      const [oldest] = given;
      if (given.size > SECRET_LIMITS.givenValues && oldest !== undefined)
        given.delete(oldest);
    },
    has: (secret) => given.has(secret),
    patterns() {
      const values = [...given];
      current ??= {
        inAnswers: patterns(patternGroups(values)),
        elsewhere: patterns(patternGroups(values.filter(isRepeatable))),
      };
      return current;
    },
  };
}
