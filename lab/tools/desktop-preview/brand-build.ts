// Applies the public brand and composer-copy proposals only to browser bundles, with portable IDs.
// Shipped desktop sources and operational configuration are never changed.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { InlineConfig, Plugin } from 'vite';

import { previewAnswer } from './answer-build';
import { replaceBetween, replaceEach, replaceOnce } from './brand-replace';
import { thinkingPatch } from './brand-thinking';
import brand from './brand.json' with { type: 'json' };
import { categorize, categorizedConstants } from './categories-build';
import { PREVIEW_NETWORK_EVENT, PREVIEW_RECOVERY } from './constants';
import {
  ADDRESS_FIELD_PREVIEW,
  BUYER_FUNDING_ADDRESS_PREVIEW,
  COPY_FIELD_PREVIEW,
} from './field-build';
import * as funds from './funds-build';
import * as journey from './journey-build';
import * as layout from './layout-build';
import { modal } from './modal-build';
import { previewModels } from './models-build';
import { plainRenderer } from './separators-build';

export { brand };
const moduleId = (value: string) => value.replaceAll('\\', '/');
export function transformBrand(source: string, id: string, desktop: string) {
  const categorized = categorize(source, id, desktop);
  return plainRenderer(
    source,
    brandSource(categorized ?? source, id, desktop) ?? categorized,
    moduleId(id).startsWith(`${moduleId(desktop)}/src/`),
  );
}

function brandSource(source: string, id: string, desktop: string) {
  source = source.replaceAll('\r\n', '\n');
  const target = moduleId(id);
  const base = moduleId(desktop).replace(/\/$/, '');
  for (const component of [
    'DataTable',
    'CopyButton',
    'ActivitySessions',
    'Activity',
    'X402Payments',
    'Payments',
    'SpendingHistory',
    'UsdcApiKeys',
    'UsdcApiKeyDetails',
    'ModelDropdown',
    'ReasoningDropdown',
    'StatCard',
    'Settings',
    'SystemStatus',
  ]) {
    if (target === `${base}/src/ui/${component}.tsx`)
      return readFileSync(
        new URL(`./views/${component}.tsx.preview`, import.meta.url),
        'utf8',
      );
  }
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
  if (target === `${base}/src/ui/Form.tsx`)
    return (
      "import { PreviewCopyButton } from './PreviewKit';\n" +
      replaceBetween(
        source,
        'export function CopyField({',
        'export function InfoTip(',
        COPY_FIELD_PREVIEW,
      )
    );
  if (target === `${base}/src/ui/ComposerFunding.tsx`)
    return replaceOnce(
      source,
      '    matchingBudget &&\n    !error &&',
      '    matchingBudget &&\n    window.previewAccountBudget.current().limited &&\n    !error &&',
    );
  if (target === `${base}/src/ui/Dropdown.tsx`)
    return replaceOnce(
      source,
      'const width = menu.getBoundingClientRect().width;',
      'const width = menu.offsetWidth;',
    );
  if (target === `${base}/src/ui/ModelMark.tsx`)
    return replaceOnce(
      source,
      '<span className="model-mark" data-model={name} aria-hidden="true">\n      <span',
      '<span className="model-mark" data-family={family} data-model={name} aria-hidden="true">\n      <span',
    );
  if (target === `${base}/src/ui/WelcomeCredit.tsx`)
    return replaceEach(source, [
      [
        "import { Modal } from './Modal';\n",
        "import { Modal } from './Modal';\nimport { ModelMark } from './ModelMark';\nimport { modelFamily } from '@gyblos/protocol/model-family';\n",
      ],
      [
        '<strong>{model}</strong>',
        '<strong className="preview-marked-model"><ModelMark family={modelFamily(model)} name={model} />{model}</strong>',
      ],
    ]);
  if (target === `${base}/src/ui/PrivateKey.tsx`)
    return replaceEach(source, layout.PRIVATE_KEY_REWRITES);
  if (target === `${base}/src/ui/WalletBackup.tsx`)
    return replaceEach(source, layout.WALLET_BACKUP_REWRITES);
  if (target === `${base}/src/ui/constants.ts`)
    return replaceOnce(
      categorizedConstants(source),
      "UI_VIEW.CONNECT, label: 'API keys'",
      "UI_VIEW.CONNECT, label: 'Connect agents'",
    );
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
        '  const agentGuide = useAgentGuide();\n  const [commandsOpen, setCommandsOpen] = useState(false);\n  const [chatBusy, setChatBusy]',
      ],
      [
        "} else if (key === 'k') {\n        event.preventDefault();\n        navigate(UI_VIEW.MODELS);",
        "} else if (key === 'k') {\n        event.preventDefault();\n        setCommandsOpen(true);",
      ],
      [
        '<BuyerSidebar',
        `<BuyerSidebar
        commandsOpen={commandsOpen}
        setCommandsOpen={setCommandsOpen}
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
        '  if (marker === undefined) return null;',
        `  const [destination, setDestination] = useState<View>();
  const entry = new URLSearchParams(location.search);
  if (marker === undefined) return null;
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
  if (target === `${base}/src/x402-model.ts`)
    return replaceEach(source, [
      ["'USDC · devnet'", "'USDC'"],
      ["'USDC · mainnet'", "'USDC'"],
      [
        'Only Solana devnet and mainnet USDC are supported',
        'Unsupported payment network',
      ],
      [
        "String(BigInt(atomic) % scale).padStart(DESKTOP_X402.ATOMIC_DECIMALS, '0')\n  );",
        "String(BigInt(atomic) % scale).padStart(DESKTOP_X402.ATOMIC_DECIMALS, '0')\n  ).replace(/0+$/, '').replace(/\\.$/, '');",
      ],
    ]);
  if (target === `${base}/src/ui/DesktopNetworkState.tsx`)
    return replaceOnce(
      source,
      'void store.load();',
      `void store.load();\n    const reload = () => void store.load();\n    window.addEventListener('${PREVIEW_NETWORK_EVENT}', reload);\n    return () => window.removeEventListener('${PREVIEW_NETWORK_EVENT}', reload);`,
    );
  if (target === `${base}/src/network-view.ts`)
    return replaceOnce(source, "'Free · Gyblos network'", "''");
  if (target === `${base}/src/ui/SellerRecovery.tsx`)
    return replaceOnce(
      source,
      'useState<string | null>(null)',
      `useState<string | null>(new URLSearchParams(location.search).get('review') === '${PREVIEW_RECOVERY.QUERY}' ? '${PREVIEW_RECOVERY.CHANNEL}' : null)`,
    );
  if (target === `${base}/src/ui/BuyerFunding.tsx`)
    return replaceBetween(
      source.replaceAll(
        'Could not open the devnet faucet.',
        'Could not open the testnet faucet.',
      ),
      'export function BuyerFundingAddress(',
      'export function UnlockBeforeFunding(',
      BUYER_FUNDING_ADDRESS_PREVIEW,
    );
  if (target === `${base}/src/ui/WalletOnboardingSteps.tsx`) {
    const at = source.indexOf('export function AddressField(');
    if (at < 0 || source.indexOf('\nexport function', at + 1) >= 0)
      throw new Error(
        'Desktop brand review hook changed; update the preview explicitly.',
      );
    return source.slice(0, at) + ADDRESS_FIELD_PREVIEW;
  }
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
  if (target === `${base}/src/theme.ts`) {
    for (const [name, value] of Object.entries(brand.themeTokens)) {
      const pattern = new RegExp(`  ${name}: '[^']+',`);
      if (!pattern.test(source)) throw new Error('Missing desktop brand token');
      source = source.replace(pattern, `  ${name}: '${value}',`);
    }
    return source;
  }
}
// Browser-only modules that the preview kit imports beside the desktop sources.
const PREVIEW_KIT_HELPERS = ['status-tone', 'market', 'thinking'] as const;

const PREVIEW_ONLY_VIEWS = [
  'PreviewKit',
  'BillingChannels',
  'HugeIcons',
] as const;

export function reviewBrand(desktop: string): Plugin {
  return {
    name: 'desktop-brand-review',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer === undefined) return null;
      const from = moduleId(importer);
      const kit = `${moduleId(desktop)}/src/ui/PreviewKit.tsx`;
      if (source === '@phosphor-icons/react')
        return `${desktop}/src/ui/HugeIcons.tsx`;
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
