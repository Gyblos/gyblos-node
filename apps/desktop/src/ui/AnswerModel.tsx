import { chatModelFamily } from './model-mark';
import type { ChatModel } from './model-types';
import { ModelMark } from './ModelMark';

export function AnswerModel({ model }: { model: ChatModel }) {
  return (
    <span className="pk-answer-model">
      <ModelMark family={chatModelFamily(model)} name={model.name} />
      <span className="pk-answer-model-name">{model.name}</span>
    </span>
  );
}
