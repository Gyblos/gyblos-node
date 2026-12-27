import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

import { REAL_KEY_NAME, REAL_RUN } from './constants';

export class RealRunRefusal extends Error {}

const LONGEST = 1024;
const LINE = new RegExp(`^${REAL_KEY_NAME}=([\\x21-\\x7e]*)$`);

export async function readProviderKey(file: string): Promise<string> {
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  ).catch(() => {
    throw new RealRunRefusal(`The key file cannot be opened: ${file}`);
  });
  try {
    const found = await handle.stat();
    if (!found.isFile() || found.uid !== process.getuid?.())
      throw new RealRunRefusal(`The key file must be your own file: ${file}`);
    if ((found.mode & 0o777) !== 0o600)
      throw new RealRunRefusal(
        `Only you may read the key file. Run: chmod 600 ${file}`,
      );
    if (found.size > LONGEST)
      throw new RealRunRefusal(`The key file is too long: ${file}`);
    const lines = (await handle.readFile('utf8'))
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    const key = lines.length === 1 ? LINE.exec(lines[0]!)?.[1] : undefined;
    if (key === undefined)
      throw new RealRunRefusal(
        `The key file must hold one line, ${REAL_KEY_NAME}=your key: ${file}`,
      );
    if (key === '')
      throw new RealRunRefusal(
        `The key is empty. Write it after ${REAL_KEY_NAME}= in ${file}`,
      );
    return key;
  } finally {
    await handle.close();
  }
}

export async function checkProviderKey(
  key: string,
  request: typeof fetch,
): Promise<number> {
  const response = await request(`${REAL_RUN.upstream}/key`, {
    headers: { authorization: `Bearer ${key}` },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  }).catch(() => {
    throw new RealRunRefusal('OpenRouter did not answer. Try again later.');
  });
  if (!response.ok)
    throw new RealRunRefusal(
      `OpenRouter did not accept the key (status ${response.status}).`,
    );
  const body: { data?: { limit?: unknown; limit_remaining?: unknown } } =
    await response.json().catch(() => ({}));
  const { limit, limit_remaining: left } = body.data ?? {};
  if (typeof limit !== 'number' || typeof left !== 'number')
    throw new RealRunRefusal(
      `The key has no spending limit. Set one of ${REAL_RUN.keyLimitUsd} USD in OpenRouter.`,
    );
  if (limit > REAL_RUN.keyLimitUsd)
    throw new RealRunRefusal(
      `The key may spend ${limit} USD. Lower its limit to ${REAL_RUN.keyLimitUsd} USD in OpenRouter.`,
    );
  if (left <= 0) throw new RealRunRefusal('The key has no money left.');
  return left;
}
