import { chatModelFamily } from './model-mark';
import type { CatalogModel } from './model-types';
import { ModelMark } from './ModelMark';
import { TONE } from './status-tone';
import { Tag } from './Tag';

export function SellerIdentity({
  model,
  remaining,
  verified,
}: {
  model: CatalogModel;
  remaining?: string;
  verified: boolean;
}) {
  return (
    <>
      <div className="preview-detail-head">
        <Tag tone={TONE.INFO} dot>
          Awaiting confirmation
        </Tag>
        {remaining ? (
          <Tag tone={TONE.SUCCESS} dot>
            Active channel
          </Tag>
        ) : (
          <Tag tone={TONE.WARNING} dot>
            {verified ? 'Deposit required' : 'Channel not verified'}
          </Tag>
        )}
      </div>
      <div className="paid-model-summary">
        <ModelMark family={chatModelFamily(model)} name={model.name} />
        <div>
          <strong>{model.name}</strong>
          <p className="ui-help-text">{model.family}</p>
        </div>
      </div>
    </>
  );
}
