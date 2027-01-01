// Applies the public brand and composer-copy proposals only to browser bundles, with portable IDs.
// Shipped desktop sources and operational configuration are never changed.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { InlineConfig, Plugin } from 'vite';

import { previewAnswer } from './answer-build';
import { replaceEach, replaceOnce } from './brand-replace';
import { thinkingPatch } from './brand-thinking';
import brand from './brand.json' with { type: 'json' };
import { categorize, categorizedConstants } from './categories-build';
import { PREVIEW_NETWORK_EVENT, PREVIEW_RECOVERY } from './constants';
import * as funds from './funds-build';
import * as journey from './journey-build';
import * as layout from './layout-build';
import { modal } from './modal-build';
import { previewModels } from './models-build';

export { brand };
const moduleId = (value: string) => value.replaceAll('\\', '/');
export function transformBrand(source: string, id: string, desktop: string) {
  const categorized = categorize(source, id, desktop);
  return brandSource(categorized ?? source, id, desktop) ?? categorized;
}

function brandSource(source: string, id: string, desktop: string) {
  source = source.replaceAll('\r\n', '\n');
  const target = moduleId(id);
  const base = moduleId(desktop).replace(/\/$/, '');
  for (const component of [
    'ActivitySessions',
    'Activity',
    'X402Payments',
    'Payments',
    'SpendingHistory',
    'UsdcApiKeys',
    'UsdcApiKeyDetails',
    'ModelDropdown',
    'ReasoningDropdown',
    'Settings',
    'SystemStatus',
  ]) {
    if (target === `${base}/src/ui/${component}.tsx`)
      return readFileSync(
        new URL(`./views/${component}.tsx.preview`, import.meta.url),
        'utf8',
      );
  }
  if (target === `${base}/src/ui/Icons.tsx`)
    return (
      source +
      readFileSync(
        new URL('./views/MockupIcons.tsx.preview', import.meta.url),
        'utf8',
      )
    );
  if (target === `${base}/src/ui/NetworkCatalog.tsx`) {
    const start = source.indexOf('export function NetworkCatalogPanel(');
    if (start < 0) throw new Error('Missing network catalog view hook');
    return (
      source.slice(0, start) +
      readFileSync(
        new URL('./views/NetworkSearch.tsx.preview', import.meta.url),
        'utf8',
      )
    );
  }
  if (target === `${base}/src/ui/ComposerFunding.tsx`)
    return replaceOnce(
      source,
      '    matchingBudget &&\n    !error &&',
      '    matchingBudget &&\n    window.previewAccountBudget.current().limited &&\n    !error &&',
    );
  if (target === `${base}/src/ui/PrivateKey.tsx`)
    return replaceEach(source, layout.PRIVATE_KEY_REWRITES);
  if (target === `${base}/src/ui/constants.ts`)
    return categorizedConstants(source);
  if (target === `${base}/src/ui/Models.tsx`) return previewModels(source);
  if (target === `${base}/src/desktop-app.tsx`) {
    const footer = source.replace(
      /<footer className="preview-status-bar"[\s\S]*?<\/footer>/,
      '<PreviewStatusBar version={manifest.version} status={<SystemStatus state={network.state} onRetry={network.retry} onPayments={() => navigate(UI_VIEW.PAYMENTS)} />} />',
    );
    const statusBar = replaceEach(footer, [
      [
        '      category: listing.category,',
        '      categories: listing.categories,',
      ],
      ['import { UsdcApiKeys }', 'import { UsdcApiKeys, useAgentGuide }'],
      [
        "import { PageBody } from './ui/PageBody';\n",
        "import { PageBody } from './ui/PageBody';\nimport { PREVIEW_MODELS, PreviewChatDetails, PreviewJourney, PreviewModelName, PreviewStatusBar, PreviewWelcome, previewJourneyPage, usePreviewFunds } from './ui/PreviewKit';\n",
      ],
      ...journey.APP_JOURNEY_REWRITES,
    ]);
    const funded = replaceEach(statusBar, [
      ...funds.APP_FUNDS_REWRITES,
      [
        '  const [chatBusy, setChatBusy]',
        '  const agentGuide = useAgentGuide();\n  const [chatBusy, setChatBusy]',
      ],
      ['        {quickActionsOpen && (', '        {false && ('],
      [
        '<BuyerSidebar',
        `<BuyerSidebar
        commandsOpen={quickActionsOpen}
        setCommandsOpen={setQuickActionsOpen}
        onModel={(id) => {
          const next = chatModels.find(item => item.id === id);
          if (next) {
            navigate(UI_VIEW.CHAT);
            choose(next);
          }
        }}`,
      ],
      [
        '<UsdcApiKeys',
        '<UsdcApiKeys guide={agentGuide} refreshSession={x402.refresh}',
      ],
      [
        '  if (marker === undefined) return <WorkspaceStatus />;',
        `  const [destination, setDestination] = useState<View>();
  const entry = new URLSearchParams(location.search);
  if (marker === undefined) return <WorkspaceStatus />;
  if (onboarding && !marker && !destination && entry.get('onboarding') === 'new' && !entry.has('access'))
    return <PreviewWelcome light={light} style={frameStyle} start={setDestination} />;`,
      ],
      [
        'onFinish={finishOnboarding}',
        `onFinish={(result) => {
          finishOnboarding(result);
          if (destination) {
            navigate(destination);
            setDestination(undefined);
          }
        }}`,
      ],
    ]);
    return replaceEach(funded, [
      [
        'useState(createNavigation)',
        'useState(() => ({ ...createNavigation(), current: UI_VIEW.CHAT }))',
      ],
      [
        '  const navigation = MAIN_NAV;\n',
        '  const navigation = MAIN_NAV;\n  useEffect(() => { Object.assign(window, { previewNavigate: navigate }); });\n',
      ],
      [
        "  const [chatController] = useState(() => new ChatController('first-chat'));\n",
        "  const [chatController] = useState(() => new ChatController('first-chat'));\n  useEffect(() => { Object.assign(window, { previewChatController: chatController }); });\n",
      ],
      [
        'const [light, setLight] = useState(prefersLightTheme)',
        "const [light, setLight] = useState(() => new URLSearchParams(location.search).get('theme') === 'light')",
      ],
      [
        "import type { CatalogModel as Model, View } from './ui/model-types';\n",
        "import type { CatalogModel as Model, View } from './ui/model-types';\nimport { previewChannelLimitOffer } from './ui/PreviewKit';\n",
      ],
      [
        '  const [paidModel, setPaidModel] = useState<Model | null>(null);\n',
        '  const [paidModel, setPaidModel] = useState<Model | null>(() => previewChannelLimitOffer());\n',
      ],
    ]);
  }
  if (target === `${base}/src/ui/BuyerSidebar.tsx`) {
    const start = source.indexOf('export function BuyerSidebar(');
    if (start < 0) throw new Error('Missing sidebar review hook');
    return (
      "import type { ReactNode } from 'react';\n" +
      source.slice(0, start) +
      readFileSync(
        new URL('./views/BuyerSidebar.tsx.preview', import.meta.url),
        'utf8',
      )
    );
  }
  if (target === `${base}/src/ui/WindowTitlebar.tsx`)
    return replaceEach(
      replaceOnce(
        "import { PREVIEW_EVENT, PREVIEW_NETWORKS, PreviewConversationMenu, usePreviewConversationTitle, usePreviewNetwork, usePreviewSetting } from './PreviewKit';\nimport { PREVIEW_NETWORK, PREVIEW_QUERY } from '../../../../lab/tools/desktop-preview/constants';\n" +
          source +
          readFileSync(
            new URL('./views/NetworkSwitch.tsx.preview', import.meta.url),
            'utf8',
          ),
        '<PaymentNetworkLabel notify={props.notify} />',
        '<PreviewNetwork />',
      ),
      layout.TITLEBAR_REWRITES,
    );
  if (target === `${base}/src/ui/DesktopNetworkState.tsx`)
    return replaceOnce(
      source,
      'void store.load();',
      `void store.load();\n    const reload = () => void store.load();\n    window.addEventListener('${PREVIEW_NETWORK_EVENT}', reload);\n    return () => window.removeEventListener('${PREVIEW_NETWORK_EVENT}', reload);`,
    );
  if (target === `${base}/src/ui/SellerRecovery.tsx`)
    return replaceOnce(
      source,
      'useState<string | null>(null)',
      `useState<string | null>(new URLSearchParams(location.search).get('review') === '${PREVIEW_RECOVERY.QUERY}' ? '${PREVIEW_RECOVERY.CHANNEL}' : null)`,
    );
  for (const [name, rewrites] of funds.CHAT_FILE_REWRITES)
    if (target === `${base}/src/ui/${name}`)
      return replaceEach(source, rewrites);
  if (target === `${base}/src/ui/Chat.tsx`)
    return replaceEach(source, [
      [
        '          {active && usingX402 && x402 && (\n            <ComposerFunding',
        '          {active && usingX402 && x402 && !((previewFunds.fallback && previewFunds.free) || previewFunds.blocked) && (\n            <ComposerFunding',
      ],
      ...funds.CHAT_FUNDS_REWRITES,
    ]);
  if (target === `${base}/src/ui/ChatAnswer.tsx`) return previewAnswer(source);
  const thinking = thinkingPatch(target, base, source);
  if (thinking !== null) return thinking;
}
// Browser-only modules that the preview kit imports beside the desktop sources.
const PREVIEW_KIT_HELPERS = ['status-tone', 'market', 'thinking'] as const;

const PREVIEW_ONLY_VIEWS = ['PreviewKit', 'BillingChannels'] as const;

export function reviewBrand(desktop: string): Plugin {
  return {
    name: 'desktop-brand-review',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer === undefined) return null;
      const from = moduleId(importer);
      const kit = `${moduleId(desktop)}/src/ui/PreviewKit.tsx`;
      if (
        (source === './PreviewKit' &&
          from.startsWith(`${moduleId(desktop)}/src/ui/`)) ||
        (source === './ui/PreviewKit' &&
          from === `${moduleId(desktop)}/src/desktop-app.tsx`)
      )
        return `${desktop}/src/ui/PreviewKit.tsx`;
      if (
        source === './BillingChannels' &&
        from === `${moduleId(desktop)}/src/ui/Payments.tsx`
      )
        return `${desktop}/src/ui/BillingChannels.tsx`;
      const helper = PREVIEW_KIT_HELPERS.find((name) => source === `./${name}`);
      if (helper && from === kit)
        return fileURLToPath(new URL(`./${helper}.ts`, import.meta.url));
      if (
        source === './catalog-state' &&
        from.startsWith(`${moduleId(desktop)}/src/ui/`)
      )
        return fileURLToPath(new URL('./catalog-state.ts', import.meta.url));
      return null;
    },
    load(id) {
      const view = PREVIEW_ONLY_VIEWS.find(
        (name) => moduleId(id) === `${moduleId(desktop)}/src/ui/${name}.tsx`,
      );
      if (!view) return null;
      return readFileSync(
        new URL(`./views/${view}.tsx.preview`, import.meta.url),
        'utf8',
      );
    },
    transform(source, id) {
      return transformBrand(source, id, desktop) ?? modal(source, id, desktop);
    },
  };
}
export function isolatePreviewBuild(config: InlineConfig): InlineConfig {
  return { ...config, configFile: false, envDir: false, envPrefix: [] };
}
