import { modelFamily, type ModelFamily } from '@gyblos/protocol/model-family';

import type { ChatModel } from './model-types';

export function chatModelFamily(
  model: Pick<ChatModel, 'id' | 'name' | 'catalogId'>,
): ModelFamily | null {
  for (const id of [model.catalogId, model.name, model.id]) {
    const family = id ? modelFamily(id) : null;
    if (family) return family;
  }
  return null;
}
export const modelMarkUrl = (family: ModelFamily) =>
  './assets/models/' + family + '.svg';
