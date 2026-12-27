import { createRequire } from 'node:module';

export function nativeIroh(): typeof import('@number0/iroh') {
  const load = createRequire(import.meta.url);
  return load('@number0/iroh');
}
