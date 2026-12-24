import { DECLARED_ESTIMATE } from './constants';

export const estimatedTextTokens = (...parts: readonly string[]) =>
  Math.ceil(
    new TextEncoder().encode(parts.join('')).length /
      DECLARED_ESTIMATE.bytesPerToken,
  );
