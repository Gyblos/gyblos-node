import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CODE_LANGUAGE,
  codeLanguageFromName,
  codeLanguageLabel,
  highlightCode,
} from '@gyblos/desktop/code-highlight';

void test('python fences highlight keywords, strings, comments and literals under a Python label', () => {
  assert.equal(codeLanguageFromName('python'), CODE_LANGUAGE.PYTHON);
  assert.equal(codeLanguageFromName('py'), CODE_LANGUAGE.PYTHON);
  assert.equal(codeLanguageLabel(CODE_LANGUAGE.PYTHON), 'Python');
  const code =
    'def read(path: str) -> str:  # open\n    return "ok" if None else 1\n';
  const tokens = highlightCode(code, CODE_LANGUAGE.PYTHON);
  assert.equal(tokens.map((token) => token.text).join(''), code);
  assert.ok(
    tokens.some((token) => token.kind === 'keyword' && token.text === 'def'),
  );
  assert.ok(
    tokens.some((token) => token.kind === 'comment' && token.text === '# open'),
  );
  assert.ok(
    tokens.some((token) => token.kind === 'string' && token.text === '"ok"'),
  );
  assert.ok(
    tokens.some((token) => token.kind === 'literal' && token.text === 'None'),
  );
});
