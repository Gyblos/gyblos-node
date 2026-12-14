import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { previewStyles } from '../support/desktop-preview-styles';

const views = new URL(
  '../../lab/tools/desktop-preview/views/',
  import.meta.url,
);
const transformed = async (file: string) => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  return (
    transformBrand(await readFile(file, 'utf8'), file, 'apps/desktop') ??
    (await readFile(file, 'utf8'))
  );
};

void test('preview code highlighting tokenizes shell, json, toml and ts without losing text', async () => {
  const { highlightCode } =
    await import('../../lab/tools/desktop-preview/code-highlight');
  const samples = {
    shell:
      '# run it\ncurl \'http://127.0.0.1:8000/v1\' \\\n  --header "Authorization: Bearer $GYBLOS_API_KEY"',
    json: '{\n  "model": "qwen3-0.6b",\n  "stream": false,\n  "max": 12\n}',
    toml: '# config.toml\n[model_providers.gyblos]\nname = "Gyblos"\nretries = 0',
    ts: "const client = new OpenAI({ baseURL: 'http://x' }); // ok",
  } as const;
  for (const [language, code] of Object.entries(samples)) {
    const tokens = highlightCode(code, language as keyof typeof samples);
    assert.equal(tokens.map((token) => token.text).join(''), code, language);
  }
  const kinds = (language: keyof typeof samples) =>
    new Set(
      highlightCode(samples[language], language)
        .filter((token) => token.kind)
        .map((token) => token.kind + ':' + token.text.trim()),
    );
  const shell = kinds('shell');
  assert.ok(shell.has('comment:# run it'));
  assert.ok(shell.has('command:curl'));
  assert.ok(shell.has('flag:--header'));
  assert.ok(shell.has("string:'http://127.0.0.1:8000/v1'"));
  const json = kinds('json');
  assert.ok(json.has('key:"model"'));
  assert.ok(json.has('string:"qwen3-0.6b"'));
  assert.ok(json.has('literal:false'));
  assert.ok(json.has('number:12'));
  const toml = kinds('toml');
  assert.ok(toml.has('section:[model_providers.gyblos]'));
  assert.ok(toml.has('key:name'));
  assert.ok(toml.has('number:0'));
  const ts = kinds('ts');
  assert.ok(ts.has('keyword:const'));
  assert.ok(ts.has('keyword:new'));
  assert.ok(ts.has('comment:// ok'));
});

void test('preview code highlighting tokenizes python and labels its fences', async () => {
  const { CODE_LANGUAGE, codeLanguageLabel, fenceLanguage, highlightCode } =
    await import('../../lab/tools/desktop-preview/code-highlight');
  const code =
    'def read(path: str) -> str:  # open\n    return f"{path}" if path else None';
  const tokens = highlightCode(code, CODE_LANGUAGE.PYTHON);
  assert.equal(tokens.map((token) => token.text).join(''), code);
  const kinds = new Set(
    tokens
      .filter((token) => token.kind)
      .map((token) => token.kind + ':' + token.text.trim()),
  );
  assert.ok(kinds.has('keyword:def'));
  assert.ok(kinds.has('keyword:return'));
  assert.ok(kinds.has('comment:# open'));
  assert.ok(kinds.has('literal:None'));
  assert.equal(codeLanguageLabel(CODE_LANGUAGE.PYTHON), 'Python');
  assert.equal(fenceLanguage('```python\n'), CODE_LANGUAGE.PYTHON);
  assert.equal(fenceLanguage('```py\n'), CODE_LANGUAGE.PYTHON);
  assert.equal(fenceLanguage('```ts\n'), CODE_LANGUAGE.TS);
});

void test('one preview code block shows the language, colors tokens and copies', async () => {
  const kit = await readFile(new URL('PreviewKit.tsx.preview', views), 'utf8');
  assert.match(kit, /export function CodeBlock\(/);
  assert.match(kit, /className="pk-code-language"/);
  assert.match(kit, /label=\{copied \? 'Copied' : 'Copy ' \+/);
  assert.match(kit, /data-token=\{token\.kind\}/);
  const css = await previewStyles();
  for (const kind of ['comment', 'string', 'key', 'number', 'keyword', 'flag'])
    assert.match(css, new RegExp(`\\[data-token='${kind}'\\]`));
});

void test('every mockup code sample uses the shared code block', async () => {
  const message = await transformed('apps/desktop/src/ui/MessageText.tsx');
  assert.match(message, /<CodeBlock/);
  assert.doesNotMatch(message, /<pre key=\{index\}>/);
  const keys = await readFile(
    new URL('UsdcApiKeys.tsx.preview', views),
    'utf8',
  );
  assert.match(keys, /<CodeBlock/);
  assert.doesNotMatch(keys, /<pre className="ui-code-block">/);
});

void test('detail dialogs share one summary component with room between rows', async () => {
  const kit = await readFile(new URL('PreviewKit.tsx.preview', views), 'utf8');
  assert.match(kit, /export function DetailSummary\(/);
  for (const file of ['UsdcApiKeys']) {
    const view = await readFile(new URL(`${file}.tsx.preview`, views), 'utf8');
    assert.match(view, /<DetailSummary/, file);
    assert.doesNotMatch(view, /className="preview-detail-totals"/, file);
  }
  const css = await previewStyles();
  assert.match(css, /\.modal\[data-size\] > \* \{\s*flex-shrink: 0;/);
  assert.match(
    css,
    /grid-template-columns: repeat\(auto-fit, minmax\(96px, 1fr\)\);/,
  );
});

void test('code block copy reports success only when the copy action confirms it', async () => {
  const kit = await readFile(
    'lab/tools/desktop-preview/views/PreviewKit.tsx.preview',
    'utf8',
  );
  assert.match(kit, /setCopied\(onCopy \? result === true : true\)/);
});

void test('code token kinds use canonical closed values', async () => {
  const highlight = await readFile(
    'apps/desktop/src/ui/code-highlight.ts',
    'utf8',
  );
  assert.match(highlight, /export const CODE_TOKEN = \{/);
  assert.match(
    highlight,
    /kind\?: \(typeof CODE_TOKEN\)\[keyof typeof CODE_TOKEN\]/,
  );
  assert.doesNotMatch(
    highlight,
    /, '(comment|string|key|number|literal|keyword|flag|command|variable|section)'\]/,
  );
});

void test('preview tool guide hard-codes no configuration file name', async () => {
  const source = await readFile(
    new URL('UsdcApiKeys.tsx.preview', views),
    'utf8',
  );
  for (const file of ['opencode.json', 'config.toml', 'models.json'])
    assert.doesNotMatch(
      source,
      new RegExp(`'${file.replace('.', '\\.')}'`),
      file,
    );
});

void test('preview funding and payment method rows offer only USDC, with no planned card row', async () => {
  const rows = async (file: string) =>
    [
      ...(await readFile(new URL(file, views), 'utf8')).matchAll(
        /className="preview-method-row" aria-label="([^"]+)"/g,
      ),
    ].map((match) => match[1]);
  assert.deepEqual(await rows('PreviewKit.tsx.preview'), []);
  assert.doesNotMatch(
    await readFile('apps/desktop/src/ui/BuyerFunding.tsx', 'utf8'),
    /\bCard\b/,
  );
  assert.deepEqual(await rows('Payments.tsx.preview'), ['USDC wallet']);
});
