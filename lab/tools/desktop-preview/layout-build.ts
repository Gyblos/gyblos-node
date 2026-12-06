export const TITLEBAR_REWRITES: [string, string][] = [
  [
    '      : screenLabel(props.route.current));\n',
    '      : previewScreenLabel);\n',
  ],
  [
    '  const title =\n',
    "  const previewTitle = usePreviewConversationTitle(conversation);\n  const previewMode = usePreviewMode();\n  const previewPortalSection = usePortalSection();\n  const previewPortalSectionLabel = previewPortalSection === PORTAL_SECTION.KEYS ? 'Keys' : previewPortalSection === PORTAL_SECTION.USAGE ? 'Usage' : 'Sharing';\n  const previewScreenLabel =\n    props.route.current === UI_VIEW.TOOLS && previewMode === PREVIEW_MODE.PORTAL\n      ? previewPortalSectionLabel\n      : screenLabel(props.route.current);\n  const title =\n",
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
  [
    '      </nav>\n      {props.leading}\n    </div>\n  );\n}',
    '      </nav>\n      <PreviewModeSwitch />\n    </div>\n  );\n}',
  ],
];
