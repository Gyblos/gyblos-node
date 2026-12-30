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
  add(secret: string, inUse: ReadonlySet<string>): void;
  has(secret: string): boolean;
  patterns(): GivenPatterns;
}

export function secretMemory(): SecretMemory {
  const given = new Set<string>();
  let current: GivenPatterns | undefined;
  let characters = 0;
  const oldest = (inUse: ReadonlySet<string>) => {
    const values = [...given];
    return values.find((value) => !inUse.has(value)) ?? values[0] ?? '';
  };
  const drop = (secret: string) => {
    given.delete(secret);
    characters -= secret.length;
  };
  return {
    add(secret, inUse) {
      if (secret.length > SECRET_LIMITS.givenCharacters) return;
      if (given.delete(secret)) characters -= secret.length;
      else current = undefined;
      given.add(secret);
      characters += secret.length;
      while (
        given.size > SECRET_LIMITS.givenValues ||
        characters > SECRET_LIMITS.givenTotalCharacters
      )
        drop(oldest(inUse));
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
