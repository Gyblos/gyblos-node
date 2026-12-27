import { FAMILY_NAMES, namedFamily } from '@gyblos/protocol/model-family';

const SIZE = /^[ae]?\d+(\.\d+)?b$/i;

export function modelTitle(modelId: string) {
  const id = modelId.slice(modelId.lastIndexOf('/') + 1);
  if (id !== id.toLowerCase() || /\s/.test(id)) return id;
  const family = namedFamily(id);
  if (!family) return id;
  const [head = '', ...rest] = id.split('-');
  return [
    FAMILY_NAMES[family] + head.replace(/^[a-z]+/, ''),
    ...rest.map((part) => (SIZE.test(part) ? part.toUpperCase() : part)),
  ].join(' ');
}
