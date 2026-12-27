import { createRequire } from 'node:module';

const load = createRequire(import.meta.url);

export function nativeIroh(): typeof import('@number0/iroh') {
  return load('@number0/iroh');
}
