import { readPrivateFile } from '@gyblos/runtime/private-file';

import {
  SELLER_PROBE,
  SELLER_PROBE_CODES,
  SellerProbeError,
} from './constants';

export async function readProbeQuestion(path: string): Promise<string> {
  let text: string | undefined;
  try {
    text = await readPrivateFile(path, SELLER_PROBE.questionMaxBytes);
  } catch {
    throw new SellerProbeError(SELLER_PROBE_CODES.QUESTION_INVALID);
  }
  if (text === undefined)
    throw new SellerProbeError(SELLER_PROBE_CODES.QUESTION_MISSING);
  const question = text.trim();
  if (!question)
    throw new SellerProbeError(SELLER_PROBE_CODES.QUESTION_INVALID);
  return question;
}
