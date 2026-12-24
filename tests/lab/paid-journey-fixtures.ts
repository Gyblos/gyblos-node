import { MODEL_IDS } from '@gyblos/protocol/constants';

import * as journey from '../../lab/tools/desktop-preview/paid-journey';

export const LLAMA: journey.JourneyModel = {
  id: 'llama-3-2-1b',
  name: 'Llama 3.2 1B',
  publisher: 'Meta',
  modelId: 'meta/llama-3.2-1b',
  seller: 'Community node',
  price: null,
  raisedPrice: null,
  loweredPrice: null,
};
export const DEEPSEEK: journey.JourneyPaidModel = {
  id: 'deepseek-v4-1-flash',
  name: 'DeepSeek V4.1 Flash 1214',
  publisher: 'DeepSeek',
  modelId: MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  seller: 'Seller 4b91…1f32',
  price: { input: 140_000, output: 280_000 },
  raisedPrice: journey.JOURNEY_RAISED_PRICE,
  loweredPrice: journey.JOURNEY_LOWERED_PRICE,
};
export const MODELS: readonly journey.JourneyModel[] = [LLAMA, DEEPSEEK];
