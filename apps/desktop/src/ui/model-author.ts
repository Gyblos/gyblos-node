import { modelIdentity, namedFamily } from '@gyblos/protocol/model-family';

export function unofficialAuthor(modelId: string) {
  const [author, name, ...rest] = modelId.split('/');
  if (!author || !name || rest.length || !namedFamily(name)) return undefined;
  const official = modelIdentity(name).lab;
  return modelIdentity(author + '/-').lab === official ? undefined : author;
}
