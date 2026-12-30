// Owns architectural policy and current-to-future package mapping.
// Static analysis only: this module must never load product modules or secrets.
import type {
  ICruiseOptions,
  IForbiddenRuleType,
  IRegularForbiddenRuleType,
} from 'dependency-cruiser';

export const SOURCE_ROOTS = ['apps', 'packages', 'lab', 'tooling', 'tests'];
export const PRIVATE_PATH =
  '(^|/)(?:\\.local|\\.git|dist|coverage|evidence|captures)(?:/|$)|(^|/)\\.env(?:\\.|$)|\\.(?:key|pem|log)$';
export const LAB_PATH = '^lab/';
const ADAPTER_NAME =
  /^(?:payments-.+|identity|engine-.+|transport-.+|discovery-.+|telemetry-.+)$/;
// Packages meant to leave the monorepo: they import no workspace code and only
// payment adapters (and verification) may import them.
const STANDALONE_NAMES = ['x402-upto-metered'];
const PAYMENT_ADAPTER = 'payments-[^/]+';
const PACKAGE_PATH = '^packages/';
const CORE_PATH = '^packages/core/';
const PROTOCOL_PATH = '^packages/protocol/';
const NODE_BUYER_MODULE_PATH =
  '^packages/node/src/(?:buyer(?:-|\\.)|(?:channel-reconcile-(?:job-expiry|opening-state)|opening-preparation)\\.ts$)';
export const PRODUCT_PATH = '^(?:packages/|apps/)';
const CONFIG_CHAIN_PATH = '^packages/config/src/chain\\.ts$';
const CHAIN_PATH = `(^|/)@x402/svm(?:/|$)|${CONFIG_CHAIN_PATH}`;
const BUNDLED_APP_PATH =
  '^apps/(?:desktop/src/(?:renderer\\.tsx$|ui/)|discovery-index/|analytics(?:-admin)?/|buyer-auth/|free-credits/|metrics-collector/|gateway/src/(?:edge|web)/|explorer/)';
const OUTSIDE_BUYERS =
  '^apps/(?!buyer/|seller-probe/|gateway/src/host/|node/src/buyer-)';
const SDK_PATH =
  '(^|/)(?:@solana(?:-program)?/|@x402/|@number0/iroh(?:/|$)|@huggingface/tokenizers(?:/|$))';

export const BOUNDARY_LAYERS = {
  PROTOCOL: 'protocol',
  CORE: 'core',
  INFERENCE: 'inference',
  ADAPTER: 'adapter',
  NODE: 'node',
  BUYER: 'buyer',
  CONFIG: 'config',
  RUNTIME: 'runtime',
  ANALYTICS: 'sdk-analytics',
  WORKER: 'worker',
  APPS: 'apps',
  LAB: 'lab',
  VERIFICATION: 'verification',
  STANDALONE: 'standalone',
} as const;

export type BoundaryLayer =
  (typeof BOUNDARY_LAYERS)[keyof typeof BOUNDARY_LAYERS];
export const CROSS_APP_ENTRYPOINT_EXCEPTIONS = [
  {
    source: 'apps/desktop/scripts/build.ts',
    target: 'apps/buyer/src/desktop-worker.ts',
  },
] as const;
export interface BoundaryConfig {
  forbidden: IForbiddenRuleType[];
  options: ICruiseOptions;
}

export function layerOf(source: string): BoundaryLayer | null {
  if (new RegExp(LAB_PATH).test(source)) return BOUNDARY_LAYERS.LAB;
  if (source.startsWith('tests/') || source.startsWith('tooling/'))
    return BOUNDARY_LAYERS.VERIFICATION;
  if (source.startsWith('apps/')) return BOUNDARY_LAYERS.APPS;
  const name = source.match(/^packages\/([^/]+)\//)?.[1];
  if (name === BOUNDARY_LAYERS.CORE) return BOUNDARY_LAYERS.CORE;
  if (name === BOUNDARY_LAYERS.INFERENCE) return BOUNDARY_LAYERS.INFERENCE;
  if (STANDALONE_NAMES.includes(name ?? '')) return BOUNDARY_LAYERS.STANDALONE;
  if (ADAPTER_NAME.test(name ?? '')) return BOUNDARY_LAYERS.ADAPTER;
  if (
    name === BOUNDARY_LAYERS.PROTOCOL ||
    name === BOUNDARY_LAYERS.CONFIG ||
    name === BOUNDARY_LAYERS.RUNTIME ||
    name === BOUNDARY_LAYERS.ANALYTICS ||
    name === BOUNDARY_LAYERS.WORKER ||
    name === BOUNDARY_LAYERS.NODE ||
    name === BOUNDARY_LAYERS.BUYER
  )
    return name;
  return null;
}

function standaloneRules(name: string): IRegularForbiddenRuleType[] {
  const own = `${PACKAGE_PATH}${name}/`;
  return [
    rule(
      `standalone-${name}-is-independent`,
      { path: own },
      {
        path: `^(?:packages/(?!${name}/)|apps/|lab/|tooling/|tests/)`,
      },
    ),
    rule(
      `standalone-${name}-is-only-used-by-payments`,
      {
        path: `^(?:packages/(?!(?:${PAYMENT_ADAPTER}|${name})/)|apps/|lab/)`,
      },
      { path: own },
    ),
  ];
}

function workerRules(): IRegularForbiddenRuleType[] {
  const localAnalytics =
    '(?:node/src/buyer-client-analytics|desktop/src/client-analytics)[.]ts$';
  return [
    rule(
      'analytics-independent',
      { path: '^packages/sdk-analytics/' },
      { path: '^(?:packages/(?!sdk-analytics/)|apps/|tests/|lab/|tooling/)' },
    ),
    rule(
      'analytics-consumers',
      {
        path: `^(?:packages/(?!sdk-analytics/)|apps/(?!(?:gateway/scripts|gateway/src/(?:edge|web)|analytics/src)/|${localAnalytics})|lab/|tooling/)`,
      },
      { path: '^packages/sdk-analytics/' },
    ),
    rule(
      'analytics-local-entry',
      { path: `^apps/${localAnalytics}` },
      {
        path: '^packages/sdk-analytics/',
        pathNot: '^packages/sdk-analytics/src/client[.]ts$',
      },
    ),
    rule(
      'analytics-browser-entry',
      { path: '^apps/gateway/src/web/' },
      {
        path: '^packages/sdk-analytics/',
        pathNot: '^packages/sdk-analytics/src/browser[.]ts$',
      },
    ),
    rule(
      'gateway-isolate-merchant',
      { path: '^apps/gateway/src/(?!(?:merchant|host)/)' },
      { path: '^apps/gateway/src/merchant/' },
    ),
    ...['edge', 'host', 'web'].map((area) =>
      rule(
        'gateway-isolate-' + area,
        { path: '^apps/gateway/src/(?!' + area + '/)' },
        { path: '^apps/gateway/src/' + area + '/' },
      ),
    ),
    rule(
      'worker-is-independent',
      { path: '^packages/worker/' },
      {
        path: '^(?:packages/(?!worker/)|apps/|lab/|tooling/|tests/)',
      },
    ),
    rule(
      'only-apps-import-the-worker',
      {
        path: '^(?:packages/(?!worker/)|apps/(?!(?:discovery-index|metrics-collector|analytics|buyer-auth|free-credits|rpc-proxy|gateway/src/edge)/)|lab/|tests/|tooling/)',
      },
      { path: '^packages/worker/' },
    ),
  ];
}

const SELLER_PROBE_MODULES = [
  '^packages/buyer/src/(?:constants|free-execution|free-receipt-runtime|free-selection|free-startup|profile-login|profile-session|selection-config|seller-failures|session-access)[.]ts$',
  '^packages/node/src/(?:buyer-init|buyer-runtime|receipt-uploader-startup|roles|telemetry-startup)[.]ts$',
];

function rule(
  name: string,
  from: IRegularForbiddenRuleType['from'],
  to: IRegularForbiddenRuleType['to'],
): IRegularForbiddenRuleType {
  return { name, severity: 'warn', from, to };
}

export function boundaryConfig(
  packageNames: string[],
  appNames: string[],
): BoundaryConfig {
  const adapters = packageNames.filter((name) => ADAPTER_NAME.test(name));
  const adapterPath = `^packages/(?:${adapters.join('|')})/`;
  const higherThanCore = `(?:${adapterPath}|^packages/(?:inference|node|buyer)/|^apps/)`;
  return {
    forbidden: [
      rule(
        'protocol-is-independent',
        { path: PROTOCOL_PATH },
        {
          path: '^(?:packages/(?!protocol/)|apps/|lab/|tooling/)',
        },
      ),
      rule(
        'protocol-has-no-sdk',
        { path: PROTOCOL_PATH },
        {
          dependencyTypes: [
            'npm',
            'npm-dev',
            'npm-optional',
            'npm-peer',
            'npm-no-pkg',
            'npm-unknown',
          ],
        },
      ),
      rule(
        'core-does-not-import-higher-layers',
        { path: CORE_PATH },
        { path: higherThanCore },
      ),
      rule(
        'domain-has-no-sdk',
        { path: '^packages/(?:core|inference)/' },
        { path: `${SDK_PATH}|${CONFIG_CHAIN_PATH}` },
      ),
      rule(
        'inference-only-uses-domain',
        { path: '^packages/inference/' },
        {
          path: '^(?:packages/(?!(?:inference|protocol|core|config|runtime)/)|apps/|lab/|tooling/|tests/)',
        },
      ),
      rule(
        'domain-has-no-filesystem',
        { path: '^packages/(?:protocol|core|inference)/' },
        {
          path: '^(?:node:)?fs(?:/|$)',
        },
      ),
      rule(
        'config-is-a-leaf',
        { path: '^packages/config/' },
        {
          path: '^(?:packages/(?!config/)|apps/|lab/|tooling/)',
        },
      ),
      rule(
        'chain-sdk-only-in-config-chain',
        { path: '^packages/config/src/(?!chain\\.ts$)' },
        { path: CHAIN_PATH },
      ),
      {
        name: 'bundled-apps-skip-config-chain',
        severity: 'warn',
        from: { path: BUNDLED_APP_PATH },
        to: { path: CONFIG_CHAIN_PATH, reachable: true },
      },
      rule(
        'runtime-only-uses-config',
        { path: '^packages/runtime/' },
        {
          path: '^(?:packages/(?!(?:config|runtime)/)|apps/|lab/|tooling/)',
        },
      ),
      ...workerRules(),
      rule(
        'adapters-do-not-import-composition',
        { path: adapterPath },
        { path: '^(?:packages/(?:inference|node|buyer)/|apps/)' },
      ),
      rule(
        'node-does-not-import-apps',
        { path: '^packages/node/' },
        { path: '^(?:apps/|packages/buyer/)' },
      ),
      rule(
        'buyer-does-not-import-apps',
        { path: '^packages/buyer/' },
        { path: '^apps/' },
      ),
      rule(
        'seller-modules-do-not-import-buyer-modules',
        { path: '^packages/node/src/seller(?:-|\\.)' },
        { path: NODE_BUYER_MODULE_PATH },
      ),
      rule(
        'buyer-modules-do-not-import-seller-modules',
        { path: NODE_BUYER_MODULE_PATH },
        { path: '^packages/node/src/seller(?:-|\\.)' },
      ),
      rule(
        'only-buyer-executables-import-the-buyer-package',
        { path: OUTSIDE_BUYERS },
        { path: '^packages/buyer/' },
      ),
      rule(
        'seller-probe-imports-no-paid-modules',
        { path: '^apps/seller-probe/' },
        {
          path: '^packages/(?:buyer|node|payments-[^/]+)/',
          pathNot: SELLER_PROBE_MODULES,
        },
      ),
      rule(
        'product-does-not-import-lab',
        { path: PRODUCT_PATH },
        { path: LAB_PATH },
      ),
      rule(
        'product-does-not-import-verification',
        { path: PRODUCT_PATH },
        {
          path: '^(?:tests/|tooling/)',
          pathNot: LAB_PATH,
        },
      ),
      ...adapters.map((name) =>
        rule(
          `adapter-${name}-is-independent`,
          {
            path: `${PACKAGE_PATH}${name}/`,
          },
          { path: adapterPath, pathNot: `${PACKAGE_PATH}${name}/` },
        ),
      ),
      ...packageNames
        .filter((name) => STANDALONE_NAMES.includes(name))
        .flatMap(standaloneRules),
      ...appNames.map((name) =>
        rule(
          `app-${name}-is-independent`,
          {
            path: `^apps/${name}/`,
          },
          { path: '^apps/', pathNot: `^apps/${name}/` },
        ),
      ),
    ],
    options: {
      tsPreCompilationDeps: true,
      tsConfig: { fileName: 'tsconfig.json' },
      doNotFollow: { path: '(^|/)node_modules/' },
      // analyze() restricts traversal to its vetted source inventory. Keep
      // other edges visible so excluded/private source imports fail closed.
      enhancedResolveOptions: {
        exportsFields: ['exports'],
        conditionNames: ['import', 'node', 'default', 'types'],
      },
    },
  };
}
