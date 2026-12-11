import type { BuyerApiKeySummary } from '@gyblos/protocol/buyer-api-keys';

import { usdcApiKeyPreview } from '../usdc-api-model';
import { FormField, FormInput } from './Form';

export function UsdcApiKeyField({
  keyStatus,
}: {
  keyStatus: BuyerApiKeySummary;
}) {
  return (
    <FormField label="API key" htmlFor="usdc-tool-key">
      <FormInput
        id="usdc-tool-key"
        readOnly
        value={usdcApiKeyPreview(keyStatus)}
        autoComplete="off"
        spellCheck={false}
      />
    </FormField>
  );
}
