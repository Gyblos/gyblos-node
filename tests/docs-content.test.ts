import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import test from 'node:test';

import { FREE_OUTPUT_TOKENS, MAINNET_USDC } from '@gyblos/config';
import { STATUS_RESULTS } from '@gyblos/node-app/constants';
import { AGENT_SETUP } from '@gyblos/node/agent-setup-constants';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';

import {
  checkDocsDrift,
  docTokenIssues,
  pinMatches,
  STACK_PIN_OWNERS,
  stackPinIssues,
} from '../tooling/docs-drift';
import {
  INSTRUCTION_SOURCES,
  instructionPathIssues,
} from '../tooling/docs-paths';
import { DOC_SOURCES } from '../tooling/docs-repository';

const ROOT = join(import.meta.dirname, '..');
const CONTENT = join(ROOT, 'apps/docs/content/docs');
const SPANISH = /\.es\.(mdx|json)$/;
const LEGACY_CODE = /gyb_[a-z2-7]{26}/;
const RELAY_TOKEN = /GYBLOS_RELAY_TOKEN=\S/;
// Site links in MDX: href="/…" in components and ](/…) in Markdown.
const SITE_LINK = /(?:href="|\]\()\/([^"/)]*)/g;

// Output the guide quotes verbatim, and the file that prints it inside a string literal.
const QUOTED_OUTPUT = [
  ['The seller is running', 'install.sh'],
  ['Docker is not running', 'install.sh'],
  ['Docker is not installed', 'install.sh'],
  ['Docker Compose v2 is missing', 'install.sh'],
  ['is too old', 'install.sh'],
  ['GYBLOS_RELAY_TOKEN has characters', 'install.sh'],
  ['Ollama did not start', 'install.sh'],
  ['gyblos install:', 'install.sh'],
  ['The image signature did not verify', 'install.sh'],
  ['Verified the Gyblos release signature', 'install.sh'],
  ['Seller identity (public;', 'apps/node/src/cli-doctor.ts'],
  ['Registered: this seller may now publish.', 'apps/node/src/cli-register.ts'],
  ['Already registered', 'apps/node/src/cli-register.ts'],
  [
    'Resending the previously approved registration.',
    'apps/node/src/cli-register-identity.ts',
  ],
  [
    'Pre-simulation funding estimate:',
    'apps/node/src/cli-register-identity.ts',
  ],
  ['Estimated registration cost:', 'apps/node/src/cli-register-identity.ts'],
  [
    'Sign and submit this registration? (yes/no):',
    'apps/node/src/cli-register-identity.ts',
  ],
  ['listed in the index', 'apps/node/src/cli-status-discovery.ts'],
  ['SELLER_RELAY_OFFLINE', 'packages/node/src/constants.ts'],
  [
    'DISCOVERY_IDENTITY_NOT_REGISTERED',
    'packages/discovery-http/src/constants.ts',
  ],
  ['DISCOVERY_RATE_LIMITED', 'packages/discovery-http/src/constants.ts'],
  ['DISCOVERY_UNAVAILABLE', 'packages/discovery-http/src/constants.ts'],
] as const;

async function files(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? files(path) : [path];
    }),
  );
  return nested.flat();
}

const read = (path: string) => readFile(join(ROOT, path), 'utf8');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The text appears inside one '…', "…" or `…` literal, not only in a comment.
const inLiteral = (code: string, text: string) =>
  new RegExp(`(['"\`])[^'"\`\\n]*${escape(text)}`).test(code);

const MAINNET_AUDIT_WARNING = {
  en: 'Gyblos has not had an independent security audit. Anyone can sell.',
  es: 'Gyblos no ha tenido una auditoría de seguridad independiente. Cualquiera puede vender.',
} as const;
const CHANNEL_DEPOSIT_SENTENCE = {
  buyer: {
    en: 'Each payment channel opens with 1 USDC. For safety, 1 USDC is also the maximum for now; you can lower it to 0.01 USDC. Choosing a higher amount is planned.',
    es: 'Cada canal de pago se abre con 1 USDC. Por seguridad, 1 USDC también es el máximo por ahora; puedes bajarlo hasta 0.01 USDC. Está previsto poder elegir un monto mayor.',
  },
  seller: {
    en: 'Each payment channel opens with 1 USDC. For safety, 1 USDC is also the maximum for now; the buyer can lower it to 0.01 USDC. Choosing a higher amount is planned.',
    es: 'Cada canal de pago se abre con 1 USDC. Por seguridad, 1 USDC también es el máximo por ahora; el comprador puede bajarlo hasta 0.01 USDC. Está previsto poder elegir un monto mayor.',
  },
} as const;
const MAINNET_WALLET_WARNING = {
  en: 'Keep only what you need in a mainnet wallet.',
  es: 'Guarda en una billetera de mainnet solo lo que necesitas.',
} as const;
const FEE_ROUNDING_SENTENCE = {
  en: "Current payment channels use a fixed integer fee split that cannot represent exactly 4% of the seller's net amount and round each payout down to a whole atomic unit, so the Gyblos fee collected is approximate; the fixed-split difference goes to the seller, while rounding dust goes to the payment program's own treasury, not to Gyblos.",
  es: 'Los canales de pago actuales usan un reparto entero fijo que no puede representar exactamente el 4 % del importe neto del vendedor y redondean hacia abajo cada pago a una unidad atómica entera, así que la comisión que cobra Gyblos es aproximada; la diferencia del reparto fijo va al vendedor, mientras que el residuo del redondeo va a la tesorería propia del programa de pagos, no a Gyblos.',
} as const;
const FEE_ROUNDING_LINK = {
  en: 'subject to [atomic rounding](/en/getting-started/how-it-works#offers-and-prices)',
  es: 'sujeto al [redondeo atómico](/es/getting-started/how-it-works#ofertas-y-precios)',
} as const;
const MAINNET_AUDIT_PAGES = [
  ['sellers/get-paid.mdx', 'en', 'seller'],
  ['sellers/get-paid.es.mdx', 'es', 'seller'],
  ['buyers/desktop-app.mdx', 'en', 'buyer'],
  ['buyers/desktop-app.es.mdx', 'es', 'buyer'],
  ['buyers/command-line.mdx', 'en', 'buyer'],
  ['buyers/command-line.es.mdx', 'es', 'buyer'],
  ['getting-started/beta.mdx', 'en', 'buyer'],
  ['getting-started/beta.es.mdx', 'es', 'buyer'],
] as const;

void test('docs: every page and sidebar file has an English and a Spanish version', async () => {
  const all = (await files(CONTENT)).map((path) => relative(CONTENT, path));
  const english = all.filter((path) => !SPANISH.test(path)).sort();
  const spanish = all
    .filter((path) => SPANISH.test(path))
    .map((path) => path.replace(SPANISH, '.$1'))
    .sort();
  assert.ok(english.length > 0);
  assert.deepEqual(spanish, english);
});

void test('docs: each language links only to pages in the same language', async () => {
  for (const path of await files(CONTENT)) {
    if (!path.endsWith('.mdx')) continue;
    const locale = SPANISH.test(path) ? 'es' : 'en';
    for (const [, first] of (await readFile(path, 'utf8')).matchAll(SITE_LINK))
      assert.equal(first, locale, `${relative(ROOT, path)} links to /${first}`);
  }
});

void test('docs: no page carries a legacy code or a relay token', async () => {
  for (const path of await files(CONTENT)) {
    const text = await readFile(path, 'utf8');
    assert.doesNotMatch(text, LEGACY_CODE, path);
    assert.doesNotMatch(text, RELAY_TOKEN, path);
  }
});

void test('docs: every table row has the columns of its header and no stray replacement text', async () => {
  const cells = (line: string) => line.match(/(?<!\\)\|/g)?.length ?? 0;
  for (const path of await files(CONTENT)) {
    if (!path.endsWith('.mdx')) continue;
    let header: number | undefined;
    for (const [index, line] of (await readFile(path, 'utf8'))
      .split('\n')
      .entries()) {
      const where = `${relative(ROOT, path)}:${index + 1}`;
      if (!line.startsWith('|')) {
        header = undefined;
        continue;
      }
      header ??= cells(line);
      assert.equal(cells(line), header, where);
      assert.doesNotMatch(line, /\\[0-9]/, where);
    }
  }
});

void test('docs: the seller handbook quotes output that the node still prints', async () => {
  const paths = (await files(CONTENT)).filter((path) => path.endsWith('.mdx'));
  const pages = await Promise.all(
    ['en', 'es'].map(async (locale) =>
      (
        await Promise.all(
          paths
            .filter((path) => SPANISH.test(path) === (locale === 'es'))
            .map((path) => readFile(path, 'utf8')),
        )
      ).join('\n'),
    ),
  );
  for (const [text, source] of QUOTED_OUTPUT) {
    assert.ok(inLiteral(await read(source), text), `${source}: ${text}`);
    for (const page of pages)
      assert.ok(page.includes(text), `the guide does not quote: ${text}`);
  }
  // install.sh prints the relay token bounds from two variables.
  const installer = await read('install.sh');
  const bound = (name: string) =>
    installer.match(new RegExp(`^${name}=(\\d+)$`, 'm'))?.[1];
  const bounds = `must have ${bound('RELAY_TOKEN_MIN')} to ${bound('RELAY_TOKEN_MAX')} characters`;
  assert.ok(
    installer.includes(
      'must have $RELAY_TOKEN_MIN to $RELAY_TOKEN_MAX characters',
    ),
  );
  for (const page of pages) assert.ok(page.includes(bounds), bounds);
  for (const result of Object.values(STATUS_RESULTS))
    for (const page of pages)
      assert.ok(page.includes(`\`${result}\``), `missing result ${result}`);
});

// The by-hand page shows the installer's own compose file (with a release placeholder), example, model and
// mint, so following it sets up the same seller.
void test('the manual install page matches what install.sh writes and runs', async () => {
  const installer = await read('install.sh');
  const between = (start: string, end: string) =>
    installer.slice(
      installer.indexOf(start) + start.length,
      installer.indexOf(end),
    );
  const compose = between("<<'COMPOSE'\n", '\nCOMPOSE\n').replace(
    'GYBLOS_IMAGE_PLACEHOLDER',
    'ghcr.io/gyblos/seller:VERSION@sha256:DIGEST',
  );
  const toml = between("<<'TOML'\n", '\nTOML\n')
    .replace('network = "devnet"', 'network = "mainnet"')
    .replace('devnet SOL', 'real SOL');
  const value = (name: string) =>
    installer.match(new RegExp(`^${name}=(.+)$`, 'm'))?.[1];
  for (const page of ['manual-install.mdx', 'manual-install.es.mdx']) {
    const text = await readFile(join(CONTENT, 'sellers', page), 'utf8');
    assert.ok(
      text.includes(`\`\`\`yaml\n${compose}\n\`\`\``),
      `${page}: compose`,
    );
    assert.ok(
      text.includes(`\`\`\`toml\n${toml}\n\`\`\``),
      `${page}: config.toml`,
    );
    assert.ok(
      text.includes(`ollama pull ${value('MODEL')}\n`),
      `${page}: model`,
    );
    assert.ok(
      text.includes(`--mint ${value('MAINNET_MINT')}\n`),
      `${page}: mint`,
    );
    const identity = /^RELEASE_IDENTITY='([^']+)'$/m.exec(installer)?.[1];
    assert.ok(identity && text.includes(`'${identity}'`), `${page}: identity`);
  }
});

void test('buyer error tables identify spending review responses for each API', async () => {
  for (const path of [
    join(ROOT, 'docs/buyer-api-keys.md'),
    ...['use-from-code.mdx', 'use-from-code.es.mdx'].map((name) =>
      join(CONTENT, 'buyers', name),
    ),
  ]) {
    const text = await readFile(path, 'utf8');
    const rows = text
      .split('\n')
      .filter(
        (line) => line.startsWith('|') && line.includes(BUYER_KEY_CODES.REVIEW),
      )
      .join('\n');
    assert.match(rows, /503 \(Chat Completions, Anthropic Messages\)/, path);
    assert.match(rows, /400 \(Responses\)/, path);
    assert.match(text, /x-should-retry: false/, path);
    assert.match(text, /`response\.failed`/, path);
    assert.match(text, /`response\.error\.gyblos_code`/, path);
  }
});

void test('the coding agent guide states the context fallback and paid answer bound the code uses', async () => {
  for (const [name, separator, capped, fallback, lower] of [
    [
      'use-from-code.mdx',
      ',',
      'at most ',
      '-token fallback',
      'may still ask for up to ',
    ],
    [
      'use-from-code.es.mdx',
      '.',
      'un máximo de ',
      ' tokens descrito',
      'puede pedir hasta ',
    ],
  ] as const) {
    const text = await readFile(join(CONTENT, 'buyers', name), 'utf8');
    const number = (value: number) =>
      String(value).replace(/\B(?=(\d{3})+$)/g, separator);
    assert.ok(
      text.includes(`${number(AGENT_SETUP.contextTokens)}${fallback}`),
      `${name}: context fallback`,
    );
    assert.ok(
      text.includes(`${capped}${number(BATCH_CHANNEL.maxOutputTokens)}.`),
      `${name}: paid answer bound`,
    );
    assert.ok(
      text.includes(`${lower}${number(BATCH_CHANNEL.maxOutputTokens)}`),
      `${name}: paid fallback allows the longer answer`,
    );
    assert.ok(
      text.includes(`${number(FREE_OUTPUT_TOKENS.max)},`),
      `${name}: free answer bound`,
    );
    assert.match(text, /`max_output_tokens`/, `${name}: models limit`);
  }
  for (const [name, separator] of [
    ['get-paid.mdx', ','],
    ['get-paid.es.mdx', '.'],
  ] as const) {
    const text = await readFile(join(CONTENT, 'sellers', name), 'utf8');
    const bound = BATCH_CHANNEL.maxOutputTokens
      .toLocaleString('en-US')
      .replace(',', separator);
    assert.ok(
      ['output tokens', 'tokens de salida'].some((unit) =>
        text.includes(`${bound} ${unit}`),
      ),
      `${name}: paid answer bound`,
    );
  }
  const guide = (await read('docs/running-a-node.md')).replace(/\s+/g, ' ');
  assert.ok(
    guide.includes(
      `at least ${BATCH_CHANNEL.standardOutputTokens.toLocaleString('en-US')} and at most ${BATCH_CHANNEL.maxOutputTokens.toLocaleString('en-US')}`,
    ),
    'running-a-node.md: models limit',
  );
});

void test('docs: payment fee rounding is public in both languages', async () => {
  for (const [name, locale] of [
    ['how-it-works.mdx', 'en'],
    ['how-it-works.es.mdx', 'es'],
  ] as const) {
    const text = await readFile(join(CONTENT, 'getting-started', name), 'utf8');
    assert.ok(text.includes(FEE_ROUNDING_SENTENCE[locale]), name);
  }
  for (const [name, locale] of [
    ['get-paid.mdx', 'en'],
    ['get-paid.es.mdx', 'es'],
  ] as const) {
    const text = await readFile(join(CONTENT, 'sellers', name), 'utf8');
    assert.ok(text.includes(FEE_ROUNDING_LINK[locale]), name);
  }
});

void test('docs: mainnet pages state the audit warning in both languages', async () => {
  for (const [name, locale, reader] of MAINNET_AUDIT_PAGES) {
    const text = await readFile(join(CONTENT, name), 'utf8');
    assert.ok(
      text.includes(
        `${MAINNET_AUDIT_WARNING[locale]} ${CHANNEL_DEPOSIT_SENTENCE[reader][locale]}`,
      ),
      `${name}: audit warning`,
    );
    assert.ok(
      text.includes(MAINNET_WALLET_WARNING[locale]),
      `${name}: mainnet wallet warning`,
    );
  }
});

void test('docs: the security policy describes the unaudited mainnet launch and key care', async () => {
  const text = (await read('SECURITY.md')).replace(/\s+/g, ' ');
  assert.doesNotMatch(text, /devnet-only/);
  assert.ok(text.includes('has not completed an independent security audit'));
  assert.ok(text.includes('real USDC and real SOL'));
  assert.ok(text.includes('open seller registration'));
  assert.ok(text.includes('at most 1 USDC per payment channel'));
  assert.ok(text.includes('keys must be unique and minimally funded'));
});

void test('docs: seller registration follows the configured network in both languages', async () => {
  const english = (
    await readFile(join(CONTENT, 'reference/cli.mdx'), 'utf8')
  ).replace(/\s+/g, ' ');
  const spanish = (
    await readFile(join(CONTENT, 'reference/cli.es.mdx'), 'utf8')
  ).replace(/\s+/g, ' ');
  assert.doesNotMatch(english, /submits a devnet registration/);
  assert.ok(
    english.includes(
      "submits a registration that costs SOL on the seller's configured network",
    ),
  );
  assert.doesNotMatch(spanish, /un registro en devnet/);
  assert.ok(
    spanish.includes(
      'un registro que cuesta SOL en la red configurada del vendedor',
    ),
  );
});

void test('docs: mainnet buyer wording no longer implies devnet only', async () => {
  const payments = (await read('docs/payments.md')).replace(/\s+/g, ' ');
  const configuration = (await read('docs/configuration.md')).replace(
    /\s+/g,
    ' ',
  );
  assert.ok(!payments.includes('the desktop app stays on devnet'));
  assert.ok(!configuration.includes('the desktop app stay on devnet for now'));
  assert.ok(payments.includes('the desktop network switch selects mainnet'));
  assert.ok(configuration.includes('the desktop Testnet switch select devnet'));
  const howItWorks = (
    await readFile(join(CONTENT, 'getting-started/how-it-works.mdx'), 'utf8')
  ).replace(/\s+/g, ' ');
  const howItWorksEs = (
    await readFile(join(CONTENT, 'getting-started/how-it-works.es.mdx'), 'utf8')
  ).replace(/\s+/g, ' ');
  assert.ok(!howItWorks.includes('every payment uses **devnet USDC**'));
  assert.ok(!howItWorksEs.includes('todos los pagos usan **USDC de devnet**'));
  assert.ok(
    howItWorks.includes(
      'The [mainnet](/en/sellers/get-paid#mainnet) uses real USDC.',
    ),
  );
  assert.ok(
    howItWorksEs.includes(
      'El [mainnet](/es/sellers/get-paid#mainnet) usa USDC real.',
    ),
  );
  assert.ok(howItWorks.includes('8004 agent registry** on Solana,'));
  assert.ok(howItWorksEs.includes('registro de agentes 8004** de Solana,'));
  assert.ok(howItWorks.includes('payment channel** on Solana.'));
  assert.ok(howItWorksEs.includes('canal de pago** en Solana.'));
  for (const [name, text] of [
    [
      'glossary.mdx',
      '8004 agent registry | The on-chain registry on Solana where',
    ],
    [
      'glossary.es.mdx',
      'Registro de agentes 8004 | El registro en cadena de Solana donde',
    ],
  ] as const) {
    const glossary = (
      await readFile(join(CONTENT, 'getting-started', name), 'utf8')
    ).replace(/\s+/g, ' ');
    assert.ok(glossary.includes(text), name);
  }
  const readme = (await read('README.md')).replace(/\s+/g, ' ').toLowerCase();
  assert.ok(readme.includes('mainnet'));
  assert.ok(readme.includes('unique, minimally funded keys'));
  const limitations = (await read('docs/limitations.md')).replace(/\s+/g, ' ');
  assert.ok(
    limitations.includes(
      '`gyblos buyer` and the desktop app can be set up for mainnet',
    ),
  );
  const sessions = (await read('docs/payment-sessions.md')).replace(
    /\s+/g,
    ' ',
  );
  assert.ok(sessions.includes('mainnet'));
  assert.ok(sessions.includes('1 USDC'));

  assert.ok(
    configuration.includes(
      "`gyblos setup` takes a new role's default RPC from its mint: devnet USDC gets the devnet RPC and mainnet USDC the mainnet RPC (`GYBLOS_RPC_URL` overrides it).",
    ),
  );
  assert.ok(!configuration.includes("the role's RPC serves devnet"));
  assert.ok(
    configuration.includes("the role's RPC serves the seller's network"),
  );
  assert.ok(!configuration.includes('below 0.01 devnet SOL'));

  const running = (await read('docs/running-a-node.md')).replace(/\s+/g, ' ');
  assert.ok(!running.includes('Everything here runs on Solana devnet.'));
  assert.ok(
    running.includes(
      'Mainnet is the default; devnet is the optional test network, and sections name it where behavior or setup differs.',
    ),
  );
  assert.ok(!running.includes('Product roles use devnet USDC as the mint'));
  assert.ok(
    running.includes(
      'otherwise the default RPC follows the mint: mainnet USDC uses the mainnet RPC and other mints use the devnet RPC',
    ),
  );

  const beta = (
    await readFile(join(CONTENT, 'getting-started/beta.mdx'), 'utf8')
  ).replace(/\s+/g, ' ');
  const betaEs = (
    await readFile(join(CONTENT, 'getting-started/beta.es.mdx'), 'utf8')
  ).replace(/\s+/g, ' ');
  assert.ok(
    beta.includes(
      'The desktop app opens on **Mainnet**, and [`gyblos buyer init`](/en/buyers/command-line) sets up a mainnet buyer.',
    ),
  );
  assert.ok(
    betaEs.includes(
      'La app de escritorio abre en **Mainnet**, y [`gyblos buyer init`](/es/buyers/command-line) prepara un comprador de mainnet.',
    ),
  );

  const privacy = (
    await readFile(join(CONTENT, 'reference/data-and-privacy.mdx'), 'utf8')
  ).replace(/\s+/g, ' ');
  const privacyEs = (
    await readFile(join(CONTENT, 'reference/data-and-privacy.es.mdx'), 'utf8')
  ).replace(/\s+/g, ' ');
  assert.ok(
    privacy.includes(
      "On mainnet (the desktop app's Mainnet, [`gyblos buyer init`](/en/buyers/command-line#mainnet), or a mainnet seller) they are public mainnet transactions that move real USDC and SOL.",
    ),
  );
  assert.ok(
    privacyEs.includes(
      'En mainnet (la opción Mainnet de la app de escritorio, [`gyblos buyer init`](/es/buyers/command-line#mainnet) o un vendedor de mainnet) son transacciones públicas en mainnet que mueven USDC y SOL reales.',
    ),
  );
});

void test('docs drift: every quoted version names the manifest that pins it', () => {
  const owners = [
    {
      label: 'TS',
      version: '6.0.3',
      location: 'devDependencies.typescript in package.json',
    },
  ];
  const document = '# Stack\n\n| Language | TypeScript | TS 5.9 | why |\n';
  const issues = stackPinIssues(document, 'docs/stack.md', owners);
  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.line, 3);
  assert.match(
    issues[0]?.message ?? '',
    /"TS 5\.9" does not match TS 6\.0\.3 \(devDependencies\.typescript in package\.json\)/,
  );
  assert.equal(pinMatches('10', '10.12.1'), true);
  assert.equal(pinMatches('5.9', '6.0.3'), false);
  assert.equal(
    stackPinIssues('pnpm 10', 'docs/stack.md', [
      { label: 'pnpm', version: '10.12.1', location: 'package.json' },
    ]).length,
    0,
  );
  assert.equal(
    stackPinIssues('pnpm 9', 'docs/stack.md', [
      { label: 'pnpm', version: '10.12.1', location: 'package.json' },
    ]).length,
    1,
  );
  assert.equal(
    stackPinIssues('the `@number0/iroh` 1.1.0 binding', 'docs/limitations.md', [
      {
        label: 'Iroh',
        version: '1.2.0',
        location: 'package.json',
        package: '@number0/iroh',
      },
    ]).length,
    1,
  );
  const prose = [
    { label: 'next', version: '16.4.6', location: 'package.json' },
    { label: 'kit', version: '5.1.0', location: 'package.json' },
  ];
  assert.deepEqual(
    stackPinIssues(
      'The buyer retries the next 3 requests, then kit 2 more.',
      'docs/running-a-node.md',
      prose,
    ),
    [],
  );
  assert.equal(
    stackPinIssues('```\nexpress 3.0.0\n```\n', 'docs/example.md', [
      { label: 'express', version: '4.22.3', location: 'package.json' },
    ]).length,
    0,
  );
  assert.equal(
    stackPinIssues('next 16.4.5 ships', 'docs/example.md', prose).length,
    1,
  );
  assert.equal(
    stackPinIssues(
      'Node.js 24.20.0 and Semgrep Community Edition 1.180.0',
      'docs/example.md',
      [
        {
          label: 'Node',
          version: '24.22.1',
          location: 'engines.node in package.json',
        },
        {
          label: 'semgrep',
          version: '1.183.0',
          location: '.github/workflows/semgrep.yml',
        },
      ],
    ).length,
    2,
  );
});

void test('docs drift: a baseline accepts exactly the drift it recorded', () => {
  const owners = [
    { label: 'TS', version: '6.0.3', location: 'package.json' },
    { label: 'hono', version: '4.13.23', location: 'package.json' },
  ];
  const recorded = { TS: { '5.9': '6.0.3' } };
  assert.deepEqual(
    stackPinIssues('TS 5.9', 'docs/stack.md', owners, recorded),
    [],
  );
  const fixed = stackPinIssues('TS 6.0.3', 'docs/stack.md', owners, recorded);
  assert.equal(fixed.length, 1);
  assert.match(fixed[0]?.message ?? '', /remove it/);
  const moved = stackPinIssues(
    'TS 5.9',
    'docs/stack.md',
    [
      { label: 'TS', version: '6.1.0', location: 'package.json' },
      { label: 'hono', version: '4.13.23', location: 'package.json' },
    ],
    recorded,
  );
  assert.equal(moved.length, 2);
  assert.match(
    moved.map((issue) => issue.message).join('\n'),
    /recorded against 6\.0\.3/,
  );
  const further = stackPinIssues('TS 5.10', 'docs/stack.md', owners, recorded);
  assert.equal(further.length, 2);
});

void test('docs drift: quoted commands, variables, routes and flags name the code that owns them', () => {
  const corpus = {
    scripts: new Set(['check']),
    code: "const name = 'GYBLOS_HOME';\nconst route = '/v1/health';\nconst flag = '--online';\n",
    cli: "const flag = '--online';\n",
  };
  const document = [
    '`pnpm check`',
    '`GYBLOS_HOME`',
    '`/v1/health`',
    '`gyblos seller status --online`',
  ].join('\n');
  assert.deepEqual(docTokenIssues(document, 'docs/example.md', corpus), []);
  const planted = [
    '`pnpm publish-all`',
    '`GYBLOS_MISSING`',
    '`/v1/missing`',
    '`gyblos seller status --missing`',
  ].join('\n');
  const issues = docTokenIssues(planted, 'docs/example.md', corpus);
  assert.equal(issues.length, 4);
  assert.deepEqual(
    issues.map((issue) => issue.line),
    [1, 2, 3, 4],
  );
  assert.match(issues[0]?.message ?? '', /pnpm publish-all.*package\.json/);
  assert.match(issues[1]?.message ?? '', /GYBLOS_MISSING.*tracked source/);
  assert.match(issues[2]?.message ?? '', /\/v1\/missing.*route literal/);
  assert.match(issues[3]?.message ?? '', /--missing.*flag/);
});

void test('docs drift: docs/ and instruction files keep their version, command, variable, route, path and flag owners', async () => {
  const report = await checkDocsDrift(ROOT);
  assert.deepEqual(
    report.issues.map(
      (issue) => `${issue.source}:${issue.line} ${issue.message}`,
    ),
    [],
  );
  assert.equal(report.pins, STACK_PIN_OWNERS.length);
  assert.ok(report.docs >= 30);
  assert.ok(report.instructions >= 12);
  assert.ok(report.tokens > 1000);
});

void test('docs drift: instruction files carry the same corpus as docs/, plus root-relative paths', () => {
  assert.ok(INSTRUCTION_SOURCES.test('AGENTS.md'));
  assert.ok(INSTRUCTION_SOURCES.test('tests/README.md'));
  assert.ok(
    INSTRUCTION_SOURCES.test('.agents/skills/gyblos-code-map/SKILL.md'),
  );
  assert.ok(!INSTRUCTION_SOURCES.test('docs/architecture.md'));
  assert.ok(DOC_SOURCES.test('tests/README.md'));
  const tree = {
    files: new Set([
      'AGENTS.md',
      'docs/README.md',
      'packages/protocol/vectors/control-v2.json',
    ]),
    directories: new Set([
      'docs/',
      'packages/',
      'packages/protocol/',
      'packages/protocol/vectors/',
    ]),
  };
  const document = [
    'Contract: `packages/protocol/vectors/control-v2.json`.',
    'Catalog: `packages/protocol/vectors/`.',
    'Runtime state stays in `.local/roles/`.',
    'Maintainer notes live in `Repos/gyblos-payments.md`.',
  ].join('\n');
  assert.deepEqual(instructionPathIssues(document, 'AGENTS.md', tree), []);
  const planted = [
    'Contract: `vectors/control-v2.json`.',
    'Catalog: `vectors/`.',
    'Missing: `docs/absent.md`.',
    'Gone: `vectors/missing-v9.json`.',
    'Package: `packages/absent-package`.',
    'Relative: `components/board`.',
    'Outside: `missing/entry.ts`.',
  ].join('\n');
  const issues = instructionPathIssues(planted, 'AGENTS.md', tree);
  assert.deepEqual(
    issues.map((issue) => issue.line),
    [1, 2, 3, 4, 5],
  );
  assert.match(
    issues[0]?.message ?? '',
    /vectors\/control-v2\.json.*repository root/,
  );
});

void test('docs: the Windows npm steps set up the mint that seller init writes', async () => {
  for (const page of ['beta-guide.mdx', 'beta-guide.es.mdx']) {
    const text = await read(`apps/docs/content/docs/sellers/${page}`);
    const block = text.slice(text.indexOf('```powershell'));
    const steps = block.slice(0, block.indexOf('```', 3));
    assert.ok(steps.includes('gyblos seller init'), page);
    assert.ok(steps.includes(`--mint ${MAINNET_USDC}`), page);
  }
  const node = (await read('docs/running-a-node.md')).replace(/\s+/g, ' ');
  assert.ok(
    !node.includes('change `network = "devnet"` to `network = "mainnet"`'),
  );
});

void test('docs: upgrade errors, native commands and Windows steps match the release', async () => {
  for (const suffix of ['mdx', 'es.mdx']) {
    const page = (name: string) =>
      readFile(join(CONTENT, `${name}.${suffix}`), 'utf8');
    const troubleshooting = await page('help/troubleshooting');
    for (const code of [
      'TOKENIZER_UNAVAILABLE',
      'UNKNOWN_MODEL',
      'REMOVED_KEY',
      'BUYER_LOGIN_REQUIRED',
    ])
      assert.ok(troubleshooting.includes(`| \`${code}\``), code);
    const operate = await page('sellers/operate');
    assert.ok(operate.includes('gyblos seller service restart'));
    assert.doesNotMatch(operate, /\| `sh install\.sh` +\|/);
    const stopped = troubleshooting
      .split('\n')
      .find((line) => line.startsWith('| `STOPPED`'));
    assert.match(stopped ?? '', /`gyblos seller service restart`/);
    assert.doesNotMatch(
      await page('reference/data-and-privacy'),
      /`gyblos seller service install`/,
    );
    const offers = await page('sellers/models-offers');
    for (const model of ['qwen3.6-35b-a3b', 'deepseek-v4.1-flash-1214'])
      assert.ok(offers.includes(`--model ${model}\``), model);
    assert.ok((await page('buyers/command-line')).includes('gyblos tokenizer'));
    for (const name of [
      'reference/cli',
      'sellers/operate',
      'sellers/beta-guide',
    ])
      assert.doesNotMatch(await page(name), /scoop install cosign/);
  }
});
