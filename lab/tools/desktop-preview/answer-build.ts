import { replaceEach } from './brand-replace';
import { PREVIEW_CONTINUED_TURN } from './constants';

export function previewAnswer(source: string) {
  return (
    "import { PreviewContinuedNote, PreviewResponseSummary, PreviewThinking, previewThinkingLive } from './PreviewKit';\n" +
    replaceEach(source, [
      [
        '  onReuse: () => void;',
        '  onReuse: () => void;\n  onRegenerate?: () => void;',
      ],
      ['  onReuse,', '  onReuse,\n  onRegenerate,'],
      [
        '      {!recovery && canReuse && (',
        `      {!recovery && canReuse && onRegenerate && message.state === MESSAGE_STATE.COMPLETE && (
        <IconButton label="Regenerate response" title="Regenerate with the selected free model" disabled={reuseDisabled} onClick={onRegenerate}>
          <ArrowClockwise size={14} />
        </IconButton>
      )}
      {!recovery && canReuse && (`,
      ],
      ['import { ArrowClockwise,', 'import { PencilSimple, ArrowClockwise,'],
      [
        'onClick={onReuse}\n        >\n          <ArrowClockwise',
        'onClick={onReuse}\n        >\n          <PencilSimple',
      ],
      [
        'label="Reuse question"',
        'label="Reuse question" title="Edit question before sending"',
      ],
      [
        '<AnswerModel model={message.model} />}',
        '<AnswerModel model={message.model} />}\n      {message.state === MESSAGE_STATE.COMPLETE && <PreviewResponseSummary message={message} />}',
      ],
      [
        '      {responseDetailsAvailable(message) && (',
        '      {responseDetailsAvailable(message) && ((!window.previewShortWallet && !window.previewExhausted) || !message.failureReason) && (',
      ],
      [
        '      {props.recovery}',
        '      {message.id === ' +
          JSON.stringify(PREVIEW_CONTINUED_TURN.ANSWER_ID) +
          ' && <PreviewContinuedNote />}\n      {props.recovery}',
      ],
      [
        '      {message.text ? (\n',
        '      <PreviewThinking messageId={message.id} />\n      {message.text ? (\n',
      ],
      [
        '          hasText={!!message.text}\n',
        '          hasText={!!message.text || previewThinkingLive(message.id)}\n',
      ],
    ])
  );
}
