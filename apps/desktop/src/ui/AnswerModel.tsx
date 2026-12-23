import { chatModelFamily } from './model-mark';
import { modelTitle } from './model-title';
import type { ChatModel } from './model-types';
import { ModelMark } from './ModelMark';

export function AnswerModel({ model }: { model: ChatModel }) {
  return (
    <span className="pk-answer-model">
      <ModelMark family={chatModelFamily(model)} name={model.name} />
      <span className="pk-answer-model-name" title={model.name}>
        {modelTitle(model.name)}
      </span>
    </span>
  );
}
