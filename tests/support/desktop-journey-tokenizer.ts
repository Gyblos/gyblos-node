import { createHash } from 'node:crypto';

import { createModelTokenizer } from '@gyblos/engine-ollama';
import { MODEL_IDS } from '@gyblos/protocol/constants';
import { pinnedTokenizer } from '@gyblos/protocol/models';

import { WORD_COUNTER } from './channel-word-counter';
import { paidAcceptanceMeter } from './paid-acceptance-engine';

export const ensureModelTokenizer = async (_env: unknown, model: string) => {
  if (model !== MODEL_IDS.QWEN3_0_6B) return paidAcceptanceMeter;
  const hash = (text: string) =>
    createHash('sha256').update(text).digest('hex');
  return createModelTokenizer(WORD_COUNTER, {
    ...pinnedTokenizer(model)!,
    sha256: hash(WORD_COUNTER.tokenizer),
    configSha256: hash(WORD_COUNTER.config),
  });
};
export const modelTokenizer = ensureModelTokenizer;
