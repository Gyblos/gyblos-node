import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

import type { HomeEnvironment } from '@gyblos/config/home';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';

const SENT = 'gyblos:opening:sent';

export async function cliE2eEarlierRecord(
  environment: HomeEnvironment,
  nodeId: string,
  keepsRequest: boolean,
): Promise<string> {
  const paths = batchPoolPathsIn(environment);
  const { state } = batchPoolChannelPaths(paths, nodeId);
  const journal = JSON.parse(await readFile(state, 'utf8'));
  assert.equal(journal.pending[SENT], journal.channelId);
  delete journal.pending[SENT];
  await writeFile(state, JSON.stringify(journal));
  if (!keepsRequest) {
    const catalog = JSON.parse(await readFile(paths.state, 'utf8'));
    Object.assign(catalog.entries[0], { requestId: null, uncertain: false });
    await writeFile(paths.state, JSON.stringify(catalog));
  }
  return journal.channelId;
}
