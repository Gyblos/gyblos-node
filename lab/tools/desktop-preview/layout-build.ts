export const TITLEBAR_REWRITES: [string, string][] = [
  [
    '      : screenLabel(props.route.current);\n',
    '      : previewScreenLabel;\n',
  ],
  [
    '  const title =\n',
    "  const previewTitle = usePreviewConversationTitle(conversation);\n  const previewMode = usePreviewMode();\n  const previewCrewSection = useCrewSection();\n  const previewCrewSectionLabel = previewCrewSection === CREW_SECTION.KEYS ? 'Keys' : previewCrewSection === CREW_SECTION.ACTIVITY ? 'Activity' : 'Sharing';\n  const previewShellIsRail = usePreviewShell() === PREVIEW_SHELL.RAIL;\n  const previewScreenLabel =\n    props.route.current === UI_VIEW.TOOLS &&\n    (previewMode === PREVIEW_MODE.CREW || previewShellIsRail)\n      ? previewCrewSectionLabel\n      : screenLabel(props.route.current);\n  const title =\n",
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
    '      </nav>\n    </div>\n  );\n}',
    '      </nav>\n      <PreviewShellChrome />\n    </div>\n  );\n}',
  ],
];
