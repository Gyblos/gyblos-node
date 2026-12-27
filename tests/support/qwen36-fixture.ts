import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { zstdDecompressSync } from 'node:zlib';

import {
  tokenizerProfileLayout,
  type HomeEnvironment,
} from '@gyblos/config/home';
import { TOKENIZER_PROFILES } from '@gyblos/protocol/constants';

export async function installQwenTokenizer(environment: HomeEnvironment) {
  const { directory, files } = tokenizerProfileLayout(
    environment,
    TOKENIZER_PROFILES.QWEN3_6_TEXT,
  );
  const artifact = (name: string) =>
    readFile(new URL('../fixtures/qwen36-' + name, import.meta.url));
  await mkdir(directory, { recursive: true });
  await writeFile(
    files.tokenizer,
    zstdDecompressSync(await artifact('tokenizer.json.zst')),
  );
  await writeFile(files.config, await artifact('tokenizer-config.json'));
  await writeFile(files.chatTemplate, await artifact('chat-template.jinja'));
}
