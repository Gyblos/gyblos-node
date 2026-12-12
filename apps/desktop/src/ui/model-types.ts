// Shared illustrative model presentation types; no live discovery contract is implied.
import type { CatalogModelId } from '@gyblos/protocol/constants';
import type { ModelCategory } from '@gyblos/protocol/model-categories';

export type ChatModel = {
  id: string;
  offerId?: string;
  automatic?: true;
  catalogId?: CatalogModelId;
  name: string;
  free: boolean;
};
export type ModelOption = ChatModel & {
  input: number;
  output: number;
  family?: string;
  source?: (typeof import('./constants').MODEL_SOURCE)[keyof typeof import('./constants').MODEL_SOURCE];
};

export type CatalogModel = ModelOption & {
  family: string;
  categories: readonly ModelCategory[];
  context: string;
  contextTokens?: number;
  variant?: string;
  providers: number;
};
export type View =
  (typeof import('./constants').UI_VIEW)[keyof typeof import('./constants').UI_VIEW];
