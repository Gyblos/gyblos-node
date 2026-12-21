import { join } from 'node:path';

import { homeLayout, type HomeEnvironment } from './home';

export const SELLER_PROBE_PATHS = {
  directory: 'seller-probe',
  question: 'question.txt',
} as const;

export function sellerProbeLayout(environment: HomeEnvironment) {
  const root = join(homeLayout(environment).root, SELLER_PROBE_PATHS.directory);
  return { root, question: join(root, SELLER_PROBE_PATHS.question) } as const;
}
