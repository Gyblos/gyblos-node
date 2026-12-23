import { PREVIEW_PRIVATE_KEY } from './constants';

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
  [
    '  const [open, setOpen] = useState(false);\n  const ready',
    `  const [open, setOpen] = useState(() => new URLSearchParams(location.search).has('${PREVIEW_PRIVATE_KEY.QUERY}'));\n  const ready`,
  ],
];
