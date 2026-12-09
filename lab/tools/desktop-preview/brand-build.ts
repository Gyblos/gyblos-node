// Applies the public brand and composer-copy proposals only to browser bundles, with portable IDs.
// Shipped desktop sources and operational configuration are never changed.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { InlineConfig, Plugin } from 'vite';

import { replaceEach, replaceOnce } from './brand-replace';
import brand from './brand.json' with { type: 'json' };
import {
  PREVIEW_CONTINUED_TURN,
  PREVIEW_NETWORK_EVENT,
  PREVIEW_PRIVATE_KEY,
  PREVIEW_RECOVERY,
} from './constants';
import * as funds from './funds-build';
import * as layout from './layout-build';
import { previewModels } from './models-build';

export { brand };
const moduleId = (value: string) => value.replaceAll('\\', '/');
export function transformBrand(source: string, id: string, desktop: string) {
  source = source.replaceAll('\r\n', '\n');
  const target = moduleId(id);
  const base = moduleId(desktop).replace(/\/$/, '');
  for (const component of [
    'DataTable',
    'ActivitySessions',
    'Activity',
    'X402Payments',
    'Payments',
    'SpendingHistory',
    'UsdcApiKeys',
    'UsdcApiKeyDetails',
    'ModelDropdown',
    'Settings',
    'SystemStatus',
  ]) {
    if (target === `${base}/src/ui/${component}.tsx`)
      return readFileSync(
        new URL(`./views/${component}.tsx.preview`, import.meta.url),
        'utf8',
      );
  }
  if (target === `${base}/src/ui/constants.ts`)
    return replaceEach(source, [
      [
        "{ name: UI_VIEW.CONNECT, label: 'Connections' }",
        "{ name: UI_VIEW.CONNECT, label: 'API keys' }",
      ],
      [
        "{ name: UI_VIEW.ACTIVITY, label: 'Usage & payments' }",
        "{ name: UI_VIEW.ACTIVITY, label: 'Usage' }",
      ],
      [
        "    docs: 'https://www.tinyfish.ai/',\n  },\n] as const;",
        "    docs: 'https://www.tinyfish.ai/',\n  },\n  {\n    id: 'context7',\n    name: 'Context7',\n    capability: 'Library docs',\n    description: 'Current docs and examples for the libraries you code with.',\n    docs: 'https://context7.com/',\n  },\n] as const;",
      ],
      [
        "{ name: UI_VIEW.TOOLS, label: 'Applications' }",
        "{ name: UI_VIEW.TOOLS, label: 'Plugins' }",
      ],
      [
        "{ name: UI_VIEW.PAYMENTS, label: 'Usage & payments' }",
        "{ name: UI_VIEW.PAYMENTS, label: 'Billing' }",
      ],
    ]);
  if (target === `${base}/src/ui/Applications.tsx`)
    return replaceEach(source, [
      ['Web services · coming soon', 'Plugins · coming soon'],
      ['aria-label="Web applications"', 'aria-label="Plugins"'],
    ]);
  if (target === `${base}/src/ui/ChatTools.tsx`)
    return replaceEach(source, [
      ['        Applications\n', '        Plugins\n'],
      ['aria-label="Web applications"', 'aria-label="Plugins"'],
      ['label="Manage applications"', 'label="Manage plugins"'],
    ]);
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
  if (target === `${base}/src/ui/PrivateKey.tsx`)
    return replaceOnce(
      source,
      '  const [open, setOpen] = useState(false);\n  const ready',
      `  const [open, setOpen] = useState(() => new URLSearchParams(location.search).has('${PREVIEW_PRIVATE_KEY.QUERY}'));\n  const ready`,
    );
  if (target === `${base}/src/ui/Models.tsx`) return previewModels(source);
  if (target === `${base}/src/desktop-app.tsx`) {
    const footer = source.replace(
      /<footer className="preview-status-bar"[\s\S]*?<\/footer>/,
      '<PreviewStatusBar version={manifest.version} status={<SystemStatus state={network.state} onRetry={network.retry} onPayments={() => navigate(UI_VIEW.PAYMENTS)} />} />',
    );
    const statusBar = replaceEach(footer, [
      [
        "import { PageBody } from './ui/PageBody';\n",
        "import { PageBody } from './ui/PageBody';\nimport { PreviewChatDetails, PreviewStatusBar } from './ui/PreviewKit';\n",
      ],
    ]);
    const funded = replaceEach(statusBar, [...funds.APP_FUNDS_REWRITES]);
    return replaceOnce(
      replaceOnce(
        funded,
        '  const navigation = MAIN_NAV;\n',
        '  const navigation = MAIN_NAV;\n  useEffect(() => { Object.assign(window, { previewNavigate: navigate }); });\n',
      ),
      'const [light, setLight] = useState(prefersLightTheme)',
      "const [light, setLight] = useState(() => new URLSearchParams(location.search).get('theme') === 'light')",
    );
  }
  if (target === `${base}/src/ui/BuyerSidebar.tsx`) {
    const start = source.indexOf('export function BuyerSidebar(');
    if (start < 0) throw new Error('Missing sidebar review hook');
    return (
      "import { ChartBar, Key } from '@phosphor-icons/react';\nimport { PREVIEW_SHORTCUT, PreviewConversationPanel, previewCompact, previewShortcut } from './PreviewKit';\nimport type { ReactNode } from 'react';\n" +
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
        'Connect a buyer with a USDC payment channel configured in Payments.',
        'Connect a buyer with a USDC payment channel configured in Usage & payments.',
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
    return source.replaceAll(
      'Could not open the devnet faucet.',
      'Could not open the testnet faucet.',
    );
  if (target === `${base}/src/ui/Chat.tsx`)
    return replaceEach(
      source.replace(
        /\{active && usingX402 && x402 && [\s\S]*?<ComposerFunding[\s\S]*?\/>(?:\s*\))?\}/,
        '',
      ),
      funds.CHAT_FUNDS_REWRITES,
    );
  if (target === `${base}/src/ui/ChatAnswer.tsx`)
    return (
      "import { PreviewContinuedNote } from './PreviewKit';\n" +
      replaceEach(source, [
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
      ])
    );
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
const PREVIEW_KIT_HELPERS = [
  'code-highlight',
  'status-tone',
  'market',
] as const;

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
      const helper = PREVIEW_KIT_HELPERS.find((name) => source === `./${name}`);
      if (helper && from === kit)
        return fileURLToPath(new URL(`./${helper}.ts`, import.meta.url));
      return null;
    },
    load(id) {
      if (moduleId(id) !== `${moduleId(desktop)}/src/ui/PreviewKit.tsx`)
        return null;
      return readFileSync(
        new URL('./views/PreviewKit.tsx.preview', import.meta.url),
        'utf8',
      );
    },
    transform(source, id) {
      return transformBrand(source, id, desktop);
    },
  };
}
export function isolatePreviewBuild(config: InlineConfig): InlineConfig {
  return { ...config, configFile: false, envDir: false, envPrefix: [] };
}
