import { readFile, writeFile } from 'node:fs/promises';

import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { FILE_MODES } from '@gyblos/config';
import {
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config/home';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { P2P_ROLES } from '@gyblos/protocol/constants';

type BuyerConfig = ReturnType<typeof parseBuyerSelectionConfig>;

const anyVariant = (modelId: string) => ({
  modelId,
  variant: null,
  quantization: null,
});

async function edit(
  environment: HomeEnvironment,
  change: (config: BuyerConfig) => void,
) {
  const path = rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig);
  const config = parseBuyerSelectionConfig(
    parseBuyerConfigToml(await readFile(path, 'utf8')),
  );
  change(config);
  await writeFile(path, serializeBuyerConfigDocument(config), {
    mode: FILE_MODES.privateFile,
  });
}

export const journeyOwnModel = (environment: HomeEnvironment, model: string) =>
  edit(environment, ({ request }) => {
    request.selection = anyVariant(model);
  });

export const journeyAutoModels = (
  environment: HomeEnvironment,
  models: readonly string[],
) =>
  edit(environment, (config) => {
    const { selection, maxTokens } = config.request;
    config.models = [
      { id: selection.modelId, aliases: [], selection, maxTokens },
      ...models.map((modelId) => ({
        id: modelId,
        aliases: [],
        selection: anyVariant(modelId),
        maxTokens,
      })),
    ];
  });
