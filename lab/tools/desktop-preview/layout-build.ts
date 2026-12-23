import { PREVIEW, PREVIEW_PRIVATE_KEY } from './constants';

export const TITLEBAR_REWRITES: [string, string][] = [
  [
    '  const title =\n',
    '  const previewTitle = usePreviewConversationTitle(conversation);\n  const title =\n',
  ],
  ['        ? conversation.title\n', '        ? previewTitle\n'],
  [
    'data-platform={platform}',
    "data-platform={platform}\n      data-fullscreen={new URLSearchParams(location.search).get('fullscreen') === '1' || undefined}",
  ],
  [
    '<ConversationMenu\n            onNewChat={props.onNewChat}\n            chat={props.chat}\n            notify={props.notify}\n          />',
    '<PreviewConversationMenu chat={props.chat} />',
  ],
];

export const PRIVATE_KEY_REWRITES: [string, string][] = [
  ['Check, Copy, EyeSlash, Key }', 'Check, Copy, EyeSlash }'],
  [' icon={<Key size={16} weight="bold" />}', ''],
  [
    '  const [open, setOpen] = useState(false);\n  const ready',
    `  const [open, setOpen] = useState(() => new URLSearchParams(location.search).has('${PREVIEW_PRIVATE_KEY.QUERY}'));\n  const ready`,
  ],
  [
    "import { Button } from './UI';",
    "import { Button, IconButton } from './UI';\nimport { PreviewCopyIcon } from './PreviewKit';",
  ],
  ['Check, Copy, EyeSlash', 'EyeSlash'],
  ['BUTTON_VARIANT, PRIVATE_KEY', 'PRIVATE_KEY'],
  ['PRIVATE_KEY.COPIED_MS', String(PREVIEW.copyFeedbackMs)],
  [
    `        <Button
          variant={BUTTON_VARIANT.GHOST}
          aria-label="Hide private key"
          onKeyDown={(event) => {
            if (event.repeat) event.preventDefault();
          }}
          onClick={hide}
        >
          <EyeSlash size={16} />
        </Button>
        <Button
          variant={BUTTON_VARIANT.GHOST}
          aria-label="Copy private key"
          onClick={copy}
        >
          {copied ? <Check size={16} /> : <Copy size={16} />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
`,
    `        <IconButton
          label="Hide private key"
          onKeyDown={(event) => {
            if (event.repeat) event.preventDefault();
          }}
          onClick={hide}
        >
          <EyeSlash size={16} />
        </IconButton>
        <PreviewCopyIcon label="Copy private key" copied={copied} onClick={copy} />
`,
  ],
];

export const WALLET_BACKUP_REWRITES: [string, string][] = [
  [
    '  return {\n    location,',
    '  const refresh = useCallback(() => void run(BACKUP_LOCATION_ACTION.READ), [run]);\n  return {\n    location,',
  ],
  ['refresh: () => void run(BACKUP_LOCATION_ACTION.READ),', 'refresh,'],
];
