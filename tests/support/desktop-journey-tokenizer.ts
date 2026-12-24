import { paidAcceptanceMeter } from './paid-acceptance-engine';

export const ensureModelTokenizer = async () => paidAcceptanceMeter;
export const modelTokenizer = ensureModelTokenizer;
