// Shared illustrative model presentation types; no live discovery contract is implied.
import type { CatalogModelId } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

export type ChatModel = {
  id: string;
  offerId?: string;
  prices?: TokenPricesV2;
  automatic?: true;
  catalogId?: CatalogModelId;
  name: string;
  free: boolean;
};
export type ModelOption = ChatModel & {
  input: number;
  output: number;
  contextTokens?: number;
  family?: string;
  seller?: string;
  quantization?: string;
  source?: (typeof import('./constants').MODEL_SOURCE)[keyof typeof import('./constants').MODEL_SOURCE];
};

export type CatalogModel = ModelOption & {
  family: string;
  category: (typeof import('./constants').MODEL_CATEGORY)[keyof typeof import('./constants').MODEL_CATEGORY];
  context: string;
  variant?: string;
  providers: number;
};
export type View =
  (typeof import('./constants').UI_VIEW)[keyof typeof import('./constants').UI_VIEW];
