import { lstat, readFile } from 'node:fs/promises';

import {
  SELLER_PROBE,
  SELLER_PROBE_CODES,
  SellerProbeError,
} from './constants';

export async function readProbeQuestion(path: string): Promise<string> {
  let text: string;
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > SELLER_PROBE.questionMaxBytes)
      throw new SellerProbeError(SELLER_PROBE_CODES.QUESTION_INVALID);
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof SellerProbeError) throw error;
    throw new SellerProbeError(
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? SELLER_PROBE_CODES.QUESTION_MISSING
        : SELLER_PROBE_CODES.QUESTION_INVALID,
    );
  }
  const question = text.trim();
  if (!question)
    throw new SellerProbeError(SELLER_PROBE_CODES.QUESTION_INVALID);
  return question;
}
