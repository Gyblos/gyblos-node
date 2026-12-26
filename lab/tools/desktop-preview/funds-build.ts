// Preview-only rewrites for the synthetic funds-needed flow: no balance check blocks with a modal.
export const APP_FUNDS_REWRITES: readonly [string, string][] = [
  [
    '...networkModels, ...MODELS.slice(1)',
    '...networkModels, ...PREVIEW_MODELS.slice(1)',
  ],
  [
    '  const [model, setModel] = useState(MODELS[0]);',
    `  const [model, setModel] = useState(MODELS[0]);
  if (!chatModels.some((item) => model.id === item.id)) chatModels.push(model);`,
  ],
  [
    '  const [paidModel, setPaidModel] = useState<Model | null>(null);',
    `  const [paidModel, setPaidModel] = useState<Model | null>(null);
  const pendingFunds = usePreviewFunds(paidModel ?? model, !!paidModel, chatModels);
  const alternative = chatModels.find((item) => item.free && item.id === pendingFunds.free?.id);`,
  ],
  [
    '          paidModel && (\n            <Modal title="Use a paid model?"',
    `          paidModel && pendingFunds.blocked ? (
            <Modal title={paidModel.name + (pendingFunds.restriction ? ' unavailable' : ' needs funds')} lead={<ModelMark family={chatModelFamily(paidModel)} name={paidModel.name} />} close={() => setPaidModel(null)}>
              {pendingFunds.restriction && <p role="status">{pendingFunds.restriction}</p>}
              <p className="modal-note"><PreviewModelName model={model} /> stays selected. Your draft is kept.</p>
              {alternative ? (
                <Button variant={BUTTON_VARIANT.PRIMARY} className="wide" onClick={() => {
                  setPaidModel(null);
                  choose(alternative);
                }}>
                  {alternative.id === model.id ? 'Keep ' : 'Use '}<PreviewModelName model={alternative} /> for free
                </Button>
              ) : <p role="status">No free alternative is available for this offer.</p>}
              <Button className="wide" onClick={() => {
                setPaidModel(null);
                navigate(UI_VIEW.PAYMENTS);
                if (!pendingFunds.restriction) setModal(UI_DIALOG.ADD_FUNDS);
              }}>{pendingFunds.restriction ? 'Review billing' : 'Add funds'}</Button>
            </Modal>
          ) : paidModel && (
            <Modal title="Use a paid model?"`,
  ],
  [
    '                Your model stays selected. Gyblos won’t silently switch from a\n                free to a paid offer.',
    `                {pendingFunds.fallback && alternative
                  ? 'No balance. ' + alternative.name + ' will answer for free until you add funds.'
                  : 'Your current model stays selected until you confirm.'}`,
  ],
  [
    '<strong>{paidModel.name}</strong>',
    '<strong><PreviewModelName model={paidModel} /></strong>{paidModel.sellerName && <small>{paidModel.sellerName}, {paidModel.quantization}</small>}',
  ],
  [
    '      { credits, spent, budget },',
    '      { credits: Math.max(credits, (window.previewFunds?.atomic ?? 0) / 1_000_000), spent, budget },',
  ],
];
export const CHAT_FUNDS_REWRITES: readonly [string, string][] = [
  [
    'onDraft={write}',
    'onDraft={write} regenerate={!session.draft && canSend && usingX402 && effectiveModel.free ? composerState.regenerate : undefined}',
  ],
  [
    "import { ChatComposer } from './ChatComposer';",
    "import { ChatComposer } from './ChatComposer';\nimport { PreviewComposerTab, PreviewFailedTurn, previewChannelNotice, usePreviewFunds } from './PreviewKit';",
  ],
  ['free={model.free}', 'free={effectiveModel.free}'],
  [
    '    free: model.free,\n    modelId: model.id,',
    '    free: effectiveModel.free,\n    modelId: effectiveModel.id,',
  ],
  ['model={composerModel}', 'model={effectiveModel}'],
  [
    '    model,\n    send,\n    canSend,',
    '    model: effectiveModel,\n    send: { ...send, composerModel: effectiveModel },\n    canSend,',
  ],
  ['networkOnly={usingX402}', 'networkOnly={usingX402 && !!model.offerId}'],
  ['        <FailedTurn\n', '        <PreviewFailedTurn\n'],
  [
    '          onEdit={() => user && editFailedQuestion(user.text)}\n          onSendAgain={() => void submit()}\n        />',
    '          onEdit={() => user && editFailedQuestion(user.text)}\n          onSendAgain={() => void submit()}\n          onResendDraft={() => void submit()}\n          onRefreshBalance={() => void refresh()}\n        />',
  ],
  [
    '  const canSend =\n    !limitNotice &&',
    '  const previewFunds = usePreviewFunds(model, true, models);\n  const effectiveModel = previewFunds.fallback && previewFunds.free ? previewFunds.free : model;\n  // The free fallback only replaces funds and paid-terms notices; unfinished payments, expired listings and the wrong free listing still block.\n  const previewHardNotice =\n    usingX402 &&\n    (x402?.state.summary.blocked ||\n      send.freeListingMismatch ||\n      send.unsupportedListing);\n  const canSend =\n    !previewChannelNotice() &&\n    !previewFunds.blocked &&\n    (previewFunds.fallback ? !previewHardNotice : !limitNotice) &&',
  ],
  [
    '          <ChatComposer\n            disabled={loadingHistory}',
    '          <PreviewComposerTab funds={previewFunds} funding={funding} models={models} onSelectModel={onSelectModel} checking={active && usingX402 && !!payer && loading} refreshFunding={refresh} />\n          <ChatComposer\n            disabled={loadingHistory}',
  ],
  [
    '            {limitNotice ||',
    "            {(previewChannelNotice() ? previewChannelNotice() : previewFunds.restriction ? 'Review billing or choose a free model.' : previewFunds.blocked ? (previewFunds.free ? 'Add funds or choose a free model to send.' : 'No free alternative is available. Add funds to send.') : previewFunds.fallback && !previewHardNotice ? undefined : limitNotice) ||",
  ],
];

const COMPOSER_REWRITES: readonly [string, string][] = [
  [
    '  return { ...tools, setDraft, stop, start, submit, resend };',
    `  function regenerate(question: string) {
    if (session.draft || !context.x402 || !context.composerModel.free || !context.canSend) return;
    void submitTurn({ ...context, session: { ...session, draft: question } }, false);
  }
  return { ...tools, setDraft, stop, start, submit, resend, regenerate };`,
  ],
];
const TRANSCRIPT_REWRITES: readonly [string, string][] = [
  [
    '  reuseText: string | null;\n  onCopy',
    '  reuseText: string | null;\n  regenerate?: (question: string) => void;\n  onCopy',
  ],
  ['  reuseText,\n  onCopy,', '  reuseText,\n  regenerate,\n  onCopy,'],
  [
    '  onCopy(text: string, id: string): void;\n  onDraft(text: string): void;\n  onDetails(id: string): void;\n};\n\nexport function ChatTranscript',
    '  onCopy(text: string, id: string): void;\n  onDraft(text: string): void;\n  onDetails(id: string): void;\n  regenerate?: (question: string) => void;\n};\n\nexport function ChatTranscript',
  ],
  ['  onDetails,\n}: Props) {', '  onDetails,\n  regenerate,\n}: Props) {'],
  [
    '            reuseText={lastUser?.text ?? null}\n            onCopy={onCopy}',
    '            reuseText={lastUser?.text ?? null}\n            regenerate={regenerate}\n            onCopy={onCopy}',
  ],
  [
    '          onReuse={() => {',
    '          onRegenerate={regenerate && user ? () => regenerate(user.text) : undefined}\n          onReuse={() => {',
  ],
];

export const CHAT_FILE_REWRITES = [
  ['useChatComposer.ts', COMPOSER_REWRITES],
  ['ChatTranscript.tsx', TRANSCRIPT_REWRITES],
] as const;
