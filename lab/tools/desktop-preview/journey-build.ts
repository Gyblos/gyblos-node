export const APP_JOURNEY_REWRITES: readonly [string, string][] = [
  [
    '          <div className="chat-root" hidden={view !== UI_VIEW.CHAT}>',
    '          {view === UI_VIEW.CHAT && <PreviewJourney />}\n          <div className="chat-root" hidden={view !== UI_VIEW.CHAT || previewJourneyPage()}>',
  ],
];
