import { replaceEach, replaceOnce } from './brand-replace';

export function thinkingPatch(target: string, base: string, source: string) {
  if (target === `${base}/src/ui/announced-models.ts`)
    return replaceOnce(
      "import { previewCatalogId } from '../../../../lab/tools/desktop-preview/thinking';\n" +
        source,
      '        name: item.modelId,\n',
      '        name: item.modelId,\n        catalogId: previewCatalogId(item.modelId),\n',
    );
  if (target === `${base}/src/ui/chat-reasoning.ts`)
    return replaceEach(
      "import { previewReasoningSupport } from '../../../../lab/tools/desktop-preview/thinking';\n" +
        source,
      [
        [
          "import { MODEL_CATALOG, type ReasoningSupport } from '@gyblos/protocol/models';\n",
          "import type { ReasoningSupport } from '@gyblos/protocol/models';\n",
        ],
        [
          '  if (!model.catalogId) return null;\n  const support = MODEL_CATALOG.find(\n    (item) => item.id === model.catalogId,\n  )?.reasoning;\n  if (!support || support.levels.length < 2) return null;\n',
          '  const support = previewReasoningSupport(model.catalogId);\n  if (!support) return null;\n',
        ],
      ],
    );
  if (target === `${base}/src/ui/chat-send-state.ts`)
    return replaceEach(
      "import { previewThinkingChoice } from '../../../../lab/tools/desktop-preview/thinking';\n" +
        source,
      [
        [
          '  return {\n    freeOnly,\n',
          '  const shown = previewThinkingChoice(composerModel, props.reasoning, window.location.search);\n  return {\n    freeOnly,\n',
        ],
        [
          '    composerModel,\n    thinking: usingX402\n      ? null\n      : chatReasoningChoice(composerModel, props.reasoning),\n',
          '    composerModel: shown.model,\n    thinking: chatReasoningChoice(shown.model, shown.selection),\n',
        ],
      ],
    );
  if (target === `${base}/src/ui/ResponseMetrics.tsx`)
    return replaceEach(
      "import { DetailSummary, previewOutputSplit, previewThinkingState } from './PreviewKit';\n" +
        source,
      [
        [
          '  const output = message.metrics?.outputTokens ?? null;\n',
          '  const output = message.metrics?.outputTokens ?? null;\n  const split = previewOutputSplit(output, previewThinkingState(message.id)?.reasoningTokens ?? null);\n',
        ],
        [
          `      <dl className="ui-meter-legend">
        <div>
          <dt>Input</dt>
          <dd>{input ?? '—'}</dd>
        </div>
        <div>
          <dt>Output</dt>
          <dd>{output ?? '—'}</dd>
        </div>
      </dl>
`,
          `      <DetailSummary
        totals={[
          { label: 'Input', value: input ?? '—' },
          { label: 'Output', value: output ?? '—' },
        ]}
        rows={
          split
            ? [
                { label: 'Thinking', value: split.thinking, note: 'Billed as output' },
                { label: 'Answer', value: split.answer },
              ]
            : []
        }
      />
`,
        ],
      ],
    );
  return null;
}
