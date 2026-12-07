// Applies the public brand and composer-copy proposals only to browser bundles, with portable IDs.
// Shipped desktop sources and operational configuration are never changed.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { InlineConfig, Plugin } from 'vite';

import { replaceBetween, replaceEach, replaceOnce } from './brand-replace';
import brand from './brand.json' with { type: 'json' };
import {
  PREVIEW_CONTINUED_TURN,
  PREVIEW_NETWORK_EVENT,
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
  if (target === `${base}/src/ui/Models.tsx`) return previewModels(source);
  if (target === `${base}/src/desktop-app.tsx`) {
    const footer = source.replace(
      /<footer className="preview-status-bar"[\s\S]*?<\/footer>/,
      '<PreviewStatusBar version={manifest.version} status={<SystemStatus state={network.state} onRetry={network.retry} onPayments={() => navigate(UI_VIEW.PAYMENTS)} />} />',
    );
    const statusBar = replaceEach(footer, [
      [
        "import { PageBody } from './ui/PageBody';\n",
        "import { PageBody } from './ui/PageBody';\nimport { PREVIEW_MODE, PreviewChatDetails, PreviewStatusBar, usePreviewMode } from './ui/PreviewKit';\n",
      ],
    ]);
    const funded = replaceEach(statusBar, [...funds.APP_FUNDS_REWRITES]);
    const portaled = replaceOnce(
      replaceOnce(
        funded,
        '{view === UI_VIEW.TOOLS && (\n            <ToolsWorkspace\n              enabled={portal}\n              mode={mode}\n              section={portalSection}\n              onSection={setPortalSection}\n            />\n          )}',
        '{view === UI_VIEW.TOOLS && <ToolsWorkspace enabled={previewMode === PREVIEW_MODE.PORTAL} mode={previewMode === PREVIEW_MODE.PORTAL ? APP_MODE.PORTAL : APP_MODE.SOLO} section={portalSection} onSection={setPortalSection} />}',
      ),
      '}, [view, paymentMethod, chatBusy, mode]);',
      '}, [view, paymentMethod, chatBusy, mode, previewMode]);',
    );
    const unswitched = replaceBetween(
      portaled,
      '        leading={\n          <PortalModeSwitch',
      '      >\n        {paypalBusy',
      '',
    );
    const framed = replaceOnce(
      unswitched,
      '      data-mode={mode}\n',
      '      data-mode={previewMode}\n',
    );
    return replaceOnce(
      replaceOnce(
        framed,
        '  const navigation = MAIN_NAV;\n',
        '  const previewMode = usePreviewMode();\n  const navigation = previewMode === PREVIEW_MODE.PORTAL ? MAIN_NAV.filter((item) => item.name === UI_VIEW.TOOLS) : MAIN_NAV;\n  useEffect(() => { Object.assign(window, { previewNavigate: navigate }); });\n',
      ),
      'const [light, setLight] = useState(prefersLightTheme)',
      "const [light, setLight] = useState(() => new URLSearchParams(location.search).get('theme') === 'light')",
    );
  }
  if (target === `${base}/src/ui/BuyerSidebar.tsx`) {
    const start = source.indexOf('export function BuyerSidebar(');
    if (start < 0) throw new Error('Missing sidebar review hook');
    const stripped = replaceBetween(
      source,
      'const PORTAL_RAIL = [',
      'export function BuyerSidebar',
      '',
    );
    const head = stripped.slice(
      0,
      stripped.indexOf('export function BuyerSidebar('),
    );
    return (
      "import { PREVIEW_MODE, PREVIEW_SHORTCUT, PreviewConversationPanel, previewCompact, previewShortcut, setPortalSection, usePortalSection, usePreviewMode } from './PreviewKit';\nimport { Fragment, type ReactNode } from 'react';\n" +
      head +
      readFileSync(
        new URL('./views/BuyerSidebar.tsx.preview', import.meta.url),
        'utf8',
      )
    );
  }
  if (target === `${base}/src/ui/WindowTitlebar.tsx`)
    return replaceEach(
      replaceOnce(
        "import { PREVIEW_EVENT, PREVIEW_NETWORKS, PreviewConversationMenu, PreviewModeSwitch, usePortalSection, usePreviewConversationTitle, usePreviewMode, usePreviewNetwork, usePreviewSetting } from './PreviewKit';\nimport { PORTAL_SECTION, PREVIEW_MODE, PREVIEW_NETWORK, PREVIEW_QUERY } from '../../../../lab/tools/desktop-preview/constants';\n" +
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
          '      <IconButton\n        label="Response details"',
          '      {((!window.previewShortWallet && !window.previewExhausted) || !message.failureReason) && (\n      <IconButton\n        label="Response details"',
        ],
        [
          '        <Info size={14} />\n      </IconButton>\n    </div>',
          '        <Info size={14} />\n      </IconButton>\n      )}\n    </div>',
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
      if (
        (source === './Portal' &&
          from.startsWith(`${moduleId(desktop)}/src/ui/`)) ||
        (source === './ui/Portal' &&
          from === `${moduleId(desktop)}/src/desktop-app.tsx`)
      )
        return `${desktop}/src/ui/Portal.tsx`;
      const helper = PREVIEW_KIT_HELPERS.find((name) => source === `./${name}`);
      if (helper && from === kit)
        return fileURLToPath(new URL(`./${helper}.ts`, import.meta.url));
      return null;
    },
    load(id) {
      if (moduleId(id) === `${moduleId(desktop)}/src/ui/Portal.tsx`)
        return (
          "export { PORTAL_SECTION } from '../../../../lab/tools/desktop-preview/constants';\n" +
          readFileSync(
            new URL('./views/Portal.tsx.preview', import.meta.url),
            'utf8',
          )
        );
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
