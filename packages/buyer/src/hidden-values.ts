import { readPrivateFile } from '@gyblos/runtime/private-file';

import { HIDDEN_VALUES } from './secret-constants';

export async function hiddenValues(path: string): Promise<readonly string[]> {
  const text = await readPrivateFile(path, HIDDEN_VALUES.maxBytes);
  const values = (text ?? '')
    .split(/[\r\n]/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (
    text?.includes('\0') ||
    values.length > HIDDEN_VALUES.maxValues ||
    values.some(
      (value) =>
        value.length < HIDDEN_VALUES.minCharacters ||
        value.length > HIDDEN_VALUES.maxCharacters,
    )
  )
    throw new Error('hidden values invalid');
  return values;
}
