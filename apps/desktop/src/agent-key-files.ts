import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import {
  DESKTOP_AGENT_FILES,
  desktopAgentPaths,
} from '@gyblos/config/home-desktop';
import {
  AGENT_TOOLS,
  type AgentTool,
} from '@gyblos/node/agent-setup-constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { BUYER_API_KEYS } from '@gyblos/protocol/buyer-api-keys';
import {
  ensurePrivatePaymentPaths,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

const KEY_BYTES = 256;
const TEMPORARY_SUFFIX = /\.[\da-f-]{36}\.tmp$/;

function keyName(name: string) {
  if (!name.endsWith(DESKTOP_AGENT_FILES.keySuffix)) return undefined;
  const stem = name.slice(0, -DESKTOP_AGENT_FILES.keySuffix.length);
  if (BUYER_API.POLICY_PATTERN.test(stem)) return { tool: undefined, id: stem };
  const tool = Object.values(AGENT_TOOLS).find((tool) =>
    stem.startsWith(`${tool}-`),
  );
  const id = tool && stem.slice(tool.length + 1);
  return tool && id && BUYER_API.POLICY_PATTERN.test(id)
    ? { tool, id }
    : undefined;
}
async function keyFiles(profile: string) {
  const { directory } = desktopAgentPaths(profile);
  const names = await readdir(directory).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    },
  );
  return names.flatMap((name) => {
    const parsed = keyName(name.replace(TEMPORARY_SUFFIX, ''));
    return parsed
      ? [
          {
            ...parsed,
            temporary: TEMPORARY_SUFFIX.test(name),
            path: join(directory, name),
          },
        ]
      : [];
  });
}
const privateKeyPaths = (profile: string, path: string) =>
  ensurePrivatePaymentPaths({
    directory: desktopAgentPaths(profile).directory,
    lock: path,
  });

export async function readAgentKey(profile: string, id: string) {
  for (const file of await keyFiles(profile)) {
    if (file.id !== id || file.temporary) continue;
    const secret = await privateKeyPaths(profile, file.path)
      .then(() => readPrivateFile(file.path, KEY_BYTES))
      .catch(() => undefined);
    if (secret !== undefined && BUYER_API_KEYS.TOKEN_PATTERN.test(secret))
      return secret;
  }
  return undefined;
}

export async function storeAgentKey(
  profile: string,
  id: string,
  secret: string,
) {
  const path = desktopAgentPaths(profile).stored(id);
  await privateKeyPaths(profile, path);
  await writePrivateFile(path, secret, KEY_BYTES);
}

export async function writeAgentKey(
  profile: string,
  tool: AgentTool,
  id: string,
  secret: string,
) {
  const path = desktopAgentPaths(profile).key(tool, id);
  await privateKeyPaths(profile, path);
  const existed = (await keyFiles(profile)).some((file) => file.path === path);
  await writePrivateFile(path, secret, KEY_BYTES);
  return { path, existed };
}

export async function removeAgentKeys(
  profile: string,
  remove: (file: {
    tool: AgentTool | undefined;
    id: string;
    path: string;
  }) => boolean,
) {
  let complete = true;
  for (const file of await keyFiles(profile))
    if (remove(file))
      await rm(file.path, { force: true }).catch(() => {
        complete = false;
      });
  return complete;
}
