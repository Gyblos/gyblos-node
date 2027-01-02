import assert from 'node:assert/strict';
import { test } from 'node:test';

void test('preview code highlighting tokenizes shell, json, toml and ts without losing text', async () => {
  const { highlightCode } = await import('@gyblos/desktop/code-highlight');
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
