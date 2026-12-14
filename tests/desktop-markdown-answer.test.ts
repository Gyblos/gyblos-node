import assert from 'node:assert/strict';
import test from 'node:test';

import { MessageText } from '@gyblos/desktop/message-text';

import { renderMarkup } from './support/desktop-markup';

const render = (text: string, streaming = false) =>
  renderMarkup(MessageText({ text, streaming }));

void test('model answers render headings, emphasis, lists, quotes and rules as elements', () => {
  const html = render(
    [
      '# Summary',
      '## Steps',
      '',
      'Use **bold**, *italic* and `code`.',
      '',
      '1. Open the app',
      '   - Confirm the channel',
      '2. Send a prompt',
      '',
      '- First',
      '- Second',
      '',
      '> Keep the seller open.',
      '',
      '---',
    ].join('\n'),
  );
  assert.match(html, /<h1>Summary<\/h1>/);
  assert.match(html, /<h2>Steps<\/h2>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(
    html,
    /<ol>[\s\S]*<li>Open the app[\s\S]*<ul>[\s\S]*Confirm the channel[\s\S]*<\/ol>/,
  );
  assert.match(html, /<ul>[\s\S]*<li>First<\/li>/);
  assert.match(html, /<blockquote>[\s\S]*Keep the seller open/);
  assert.match(html, /<hr\/?>/);
  assert.doesNotMatch(html, /\*\*|# Summary|> Keep/);
});

void test('model answer links open only web addresses and never load in the app', () => {
  const html = render(
    '[Docs](https://docs.gyblos.com/en) [Script](javascript:alert(1)) [Data](data:text/html,hi) [Mail](mailto:help@example.org)',
  );
  assert.match(html, /<a href="https:\/\/docs\.gyblos\.com\/en">Docs<\/a>/);
  assert.doesNotMatch(html, /javascript:|data:|mailto:|target=/);
  assert.match(html, />Script</);
  assert.match(html, />Mail</);
});

void test('raw HTML, scripts and remote images in a model answer never become markup', () => {
  const html = render(
    [
      '<script>alert(1)</script>',
      '',
      'Safe <img src="https://evil.example/p.png" onerror="alert(1)"> text',
      '',
      '<div onclick="alert(1)">block</div>',
      '',
      '![pixel](https://evil.example/pixel.png)',
    ].join('\n'),
  );
  assert.doesNotMatch(
    html,
    /<script|<img|<div(?! class="reply-text")|<[a-z][^>]*\s(?:on[a-z]+|src|href)=/,
  );
  assert.doesNotMatch(html, /(?:src|href)="https:\/\/evil\.example/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /Safe/);
  assert.match(html, /pixel/);
});

void test('angle brackets and tag-like text in an answer stay visible as text', () => {
  const html = render('Use Vec<u8> and List<String>, not <div>x</div>.');
  assert.match(html, /Vec&lt;u8&gt;/);
  assert.match(html, /List&lt;String&gt;/);
  assert.match(html, /&lt;div&gt;x&lt;\/div&gt;/);
  assert.doesNotMatch(html, /<div(?! class="reply-text")/);
});

void test('raw HTML elements that load, run or navigate never become markup', () => {
  const html = render(
    [
      '<iframe srcdoc="<b>x</b>"></iframe>',
      '',
      '<object data="https://evil.example/x.swf"></object>',
      '',
      '<svg onload="alert(1)"><a xlink:href="javascript:alert(1)">x</a></svg>',
      '',
      '<style>p { color: red }</style>',
      '',
      '<form><button formaction="https://evil.example">b</button></form>',
      '',
      '<meta http-equiv="refresh" content="0;url=https://evil.example">',
    ].join('\n'),
  );
  assert.doesNotMatch(
    html,
    /<(?:iframe|object|svg|style|form|button|meta|embed|link|a|img|script)\b/,
  );
  assert.doesNotMatch(
    html,
    /<[a-z][^>]*\s(?:srcdoc|formaction|xlink:href|onload|http-equiv|src|href|data)=/,
  );
  assert.match(html, /&lt;iframe srcdoc=/);
});

void test('GFM tables and task lists render through the shared table and check marks', () => {
  const html = render(
    [
      '| Model | Price | Free |',
      '| --- | --- | --- |',
      '| qwen3-0.6b | 0 USDC | yes |',
      '',
      '- [x] Backup the recovery file',
      '- [ ] Add funds',
    ].join('\n'),
  );
  assert.match(html, /<table/);
  assert.match(html, /<caption[^>]*>Answer table<\/caption>/);
  assert.match(html, /<th[^>]*>Price<\/th>/);
  assert.match(html, /Price<\/span>0 USDC<\/td>/);
  assert.match(html, /Done: [\s\S]*Backup the recovery file/);
  assert.match(html, /To do: [\s\S]*Add funds/);
  assert.doesNotMatch(html, /<input/);
});

void test('fenced code renders through the shared code block with its language label', () => {
  const html = render(
    '```python\ndef read_file(path: str) -> str:\n    return path\n```\n\n```bash\nnpm test\n```',
  );
  assert.match(html, /<figure class="pk-code">/);
  assert.match(html, /<span class="pk-code-language">Python<\/span>/);
  assert.match(html, /data-token="keyword">def</);
  assert.match(html, /<span class="pk-code-language">SHELL<\/span>/);
  assert.doesNotMatch(html, /```/);
  assert.equal(html.match(/class="pk-code-line"/g)?.length, 3);
});

void test('a streaming answer keeps unfinished fences, tables and markers from flashing raw text', () => {
  const fence = render('Run:\n\n```python\ndef read_file(path', true);
  assert.match(fence, /<span class="pk-code-language">Python<\/span>/);
  assert.doesNotMatch(fence, /```/);

  const header = render('Models:\n\n| Model | Price | Free |', true);
  assert.match(header, /Models:/);
  assert.doesNotMatch(header, /\||<table/);

  const delimiter = render('| Model | Price |\n|---', true);
  assert.doesNotMatch(delimiter, /\||<table/);

  const table = render(
    '| Model | Price | Free |\n| --- | --- | --- |\n| Inkling | 0.02 USDC | n',
    true,
  );
  assert.match(table, /<table/);
  assert.match(table, /0\.02 USDC/);
  assert.doesNotMatch(table, /\| Inkling/);

  const bold = render('Use **bol', true);
  assert.match(bold, /Use/);
  assert.doesNotMatch(bold, /\*\*/);

  const code = render('Use `npm i', true);
  assert.match(code, /Use/);
  assert.doesNotMatch(code, /`/);
});

void test('a streaming answer keeps prose visible around a stray pipe', () => {
  const pipe = render('Run `ls | grep err` to filter', true);
  assert.match(pipe, /Run/);
  assert.match(pipe, /to filter/);
});

void test('a streaming answer holds back a header written after text but keeps the text', () => {
  const afterText = render('Prices:\n| Model | Price |', true);
  assert.match(afterText, /Prices:/);
  assert.doesNotMatch(afterText, /\|/);
});

void test('a streaming answer holds back a header that ends with a newline', () => {
  const newline = render('| Model | Price |\n', true);
  assert.doesNotMatch(newline, /\|/);
});

void test('a streaming answer keeps prose with several pipes visible', () => {
  const prose = render('Run `ls | grep err | wc -l` to count', true);
  assert.match(prose, /to count/);
  const compare = render('Compare a | b | c here', true);
  assert.match(compare, /Compare a/);
});

void test('a deeply nested quote in a model answer shows as text instead of failing the render', () => {
  const html = render('>'.repeat(2500) + ' x');
  assert.match(html, /^<div class="reply-text"><p>&gt;&gt;/);
  assert.doesNotMatch(html, /<blockquote/);
});

void test('a quote nested 64 levels still renders as a blockquote', () => {
  const html = render('>'.repeat(64) + ' x');
  assert.match(html, /<blockquote>/);
});

void test('a long line of dashes does not downgrade the rest of a model answer', () => {
  const html = render('-'.repeat(80) + '\n\n**Done**');
  assert.match(html, /<strong>Done<\/strong>/);
});

void test('a streaming tilde fence keeps its lines inside the code block', () => {
  const html = render('~~~\n| A | B |', true);
  assert.match(html, /<figure class="pk-code">/);
  assert.match(html, /\| A \| B \|/);
});

void test('a fence label followed by a file name or a line range keeps its language', () => {
  const file = render('```ts:app.ts\nconst a = 1\n```');
  assert.match(file, /<span class="pk-code-language">TypeScript<\/span>/);
  const range = render('```python{1,3}\ndef f():\n    pass\n```');
  assert.match(range, /<span class="pk-code-language">Python<\/span>/);
});

void test('an image in a table header keeps its alt text as the column label', () => {
  const html = render(
    ['| ![status](s.png) | Note |', '| --- | --- |', '| ok | fine |'].join(
      '\n',
    ),
  );
  assert.match(html, /status<\/span>ok<\/td>/);
});

void test('a streaming fence closes only with its own marker', () => {
  const table = render('```md\n~~~\n| a | b |', true);
  assert.match(table, /\| a \| b \|/);
  const code = render('~~~text\n```\nkeep `x', true);
  assert.match(code, /keep `x/);
});

void test('a list nested past the depth limit in one line shows as text instead of failing the render', () => {
  const html = render('- '.repeat(1000) + 'x');
  assert.match(html, /^<div class="reply-text"><p>- - /);
  assert.doesNotMatch(html, /<ul/);
});

void test('a list chain after a carriage return still shows as text instead of failing the render', () => {
  const html = render('x\r' + '- '.repeat(1000) + 'x');
  assert.doesNotMatch(html, /<ul/);
  const streamed = render('x\r' + '- '.repeat(1000) + 'x', true);
  assert.doesNotMatch(streamed, /<ul/);
});

void test('a list chain that nests across lines shows as text instead of failing the render', () => {
  const chain = Array.from(
    { length: 16 },
    (_, index) => ' '.repeat(128 * index) + '- '.repeat(64) + 'a',
  ).join('\n');
  const html = render(chain);
  assert.match(html, /^<div class="reply-text"><p>/);
  assert.doesNotMatch(html, /<ul/);
});

void test('a run of emphasis markers that nests too deep shows as text instead of failing the render', () => {
  const html = render('*'.repeat(4000) + 'x' + '*'.repeat(4000));
  assert.doesNotMatch(html, /<em>|<strong>/);
  assert.match(html, /^<div class="reply-text"><p>\*\*/);
});

void test('a list chain that overflows the parser shows as text instead of failing the render', () => {
  const html = render('- '.repeat(4000) + 'x');
  assert.match(html, /^<div class="reply-text"><p>- - /);
  assert.doesNotMatch(html, /<ul/);
  const streamed = render('- '.repeat(4000) + 'x', true);
  assert.doesNotMatch(streamed, /<ul/);
});

void test('a quote chain that overflows the parser shows as text instead of failing the render', () => {
  const html = render('>'.repeat(5000) + ' x');
  assert.match(html, /^<div class="reply-text"><p>&gt;&gt;/);
  assert.doesNotMatch(html, /<blockquote/);
});

void test('a carriage return ends a line for a streaming answer too', () => {
  const html = render('Intro\r| a | b |', true);
  assert.match(html, /Intro/);
  assert.doesNotMatch(html, /\|/);
});

void test('a streaming answer above 8 KB shows as plain text until it completes', () => {
  const answer =
    '## Title\n\n**bold** and [docs](https://docs.gyblos.com/en)\n\n'.repeat(
      160,
    );
  assert.ok(answer.length > 8 * 1024);
  assert.doesNotMatch(render(answer, true), /<h2>|<strong>|<a /);
  assert.match(render(answer), /<h2>Title<\/h2>/);
});

void test('a complete answer above 32 KB shows as plain text', () => {
  const answer = '## Title\n\n**bold** text\n\n'.repeat(1400);
  assert.ok(answer.length > 32 * 1024);
  const html = render(answer);
  assert.doesNotMatch(html, /<h2>|<strong>/);
  assert.match(html, /^<div class="reply-text"><p>## Title/);
});

void test('a chain of 128 or more list, quote or emphasis markers shows as text', () => {
  const quotes = render('> '.repeat(130) + 'deep');
  assert.match(quotes, /^<div class="reply-text"><p>/);
  assert.doesNotMatch(quotes, /<blockquote/);
  assert.doesNotMatch(
    render('*'.repeat(128) + 'x' + '*'.repeat(128)),
    /<em>|<strong>/,
  );
});

void test('model answer links to loopback, private and link-local hosts show as text', () => {
  for (const url of [
    'http://127.0.0.1:8080/x',
    'http://localhost:3000/',
    'http://[::1]/',
    'http://192.168.1.10/',
    'https://10.0.0.5/',
    'http://172.16.0.9/',
    'http://169.254.169.254/latest',
    'http://[fd00::1]/',
  ]) {
    const html = render(`[Local](${url})`);
    assert.doesNotMatch(html, /<a /, url);
    assert.match(html, />Local</, url);
  }
});

void test('a model answer link whose text names another host shows the target host', () => {
  const html = render('[evil.test](https://docs.gyblos.com/en)');
  assert.match(
    html,
    /<a href="https:\/\/docs\.gyblos\.com\/en">evil\.test<\/a>/,
  );
  assert.match(
    html,
    /<span class="link-target"> \(docs\.gyblos\.com\)<\/span>/,
  );
  assert.doesNotMatch(
    render('[docs.gyblos.com](https://docs.gyblos.com/en)'),
    /link-target/,
  );
});

void test('a link label that names another host shows the target however it is written', () => {
  for (const label of [
    'Docs: docs.gyblos.com',
    'docs.gyblos.com (verified)',
    'docs.gyblos.com.',
    'docs.gybl\u043Es.com',
    'gyblos.c\u043Em',
    'docs\uFF0Egyblos\uFF0Ecom',
    'docs\u3002gyblos\u3002com',
    '\u0441\u0431\u0435\u0440\u0431\u0430\u043D\u043A.\u0440\u0444',
  ]) {
    const html = render(`[${label}](https://evil.example/)`);
    assert.match(
      html,
      /<span class="link-target"> \(evil\.example\)<\/span>/,
      label,
    );
  }
});

void test('a link to a trailing-dot localhost name is text, not a link', () => {
  for (const url of [
    'http://localhost./',
    'http://localhost.:8080/',
    'http://foo.localhost./',
    'http://localhost../',
    'http://localhost.../',
    'http://foo.localhost.../',
  ]) {
    const html = render(`[Local](${url})`);
    assert.doesNotMatch(html, /<a /, url);
    assert.match(html, />Local</, url);
  }
});

void test('a line of 128 dashes is a rule, not a marker chain, so the answer still renders', () => {
  const html = render('-'.repeat(128) + '\n\n**Done**');
  assert.match(html, /<strong>Done<\/strong>/);
});

void test('a file name or product name in a link label is not treated as a host', () => {
  for (const label of ['README.md', 'Node.js', 'server.ts']) {
    const url = `https://github.com/gyblos/x/blob/main/${label}`;
    assert.doesNotMatch(render(`[${label}](${url})`), /link-target/, label);
  }
});
