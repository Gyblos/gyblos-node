const CODE = `export async function readBody(request: IncomingMessage, signal: AbortSignal) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    signal.throwIfAborted();
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
`;

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
function drawn(set: string, length: number, group = length) {
  let seed = 7;
  return Array.from({ length }, (_, index) => {
    seed = (seed * 48271) % 2147483647;
    return set[seed % set.length]! + ((index + 1) % group ? '' : ' ');
  }).join('');
}

export const RARE_SAMPLES = {
  letters: { text: drawn(LETTERS, 2400, 6), tokens: 1440 },
  capitals: { text: drawn(LETTERS.toUpperCase(), 2400, 6), tokens: 1611 },
  mixed: {
    text: drawn(LETTERS + LETTERS.toUpperCase(), 2400, 6),
    tokens: 1708,
  },
  blanks: { text: drawn(' \t\n\r', 2400), tokens: 1741 },
} as const;

export const SAMPLES = {
  russian: {
    text: 'Сегодня мы обсуждаем, как покупать и продавать вывод моделей на открытом рынке. '.repeat(
      20,
    ),
    tokens: 482,
  },
  code: { text: CODE.repeat(20), tokens: 1440 },
  numbered: {
    text: CODE.split('\n')
      .map((line, index) => `${index + 100}\t${line}`)
      .join('\n')
      .repeat(20),
    tokens: 2040,
  },
  english: {
    text: 'A seller answers a question and the buyer pays for what it received. '.repeat(
      40,
    ),
    tokens: 561,
  },
  spanish: {
    text: 'Quien vende responde una pregunta y quien compra paga lo que recibió. '.repeat(
      40,
    ),
    tokens: 761,
  },
  chinese: {
    text: '今天我们讨论如何购买和出售推理服务以及验证结果的方法。'.repeat(40),
    tokens: 960,
  },
  json: {
    text: '{"id":"a1b2c3d4","amount":"1048576","open":true,"nested":{"x":[1,2,3]}}\n'.repeat(
      40,
    ),
    tokens: 1520,
  },
  hex: {
    text: '9205548d0a5cec43637b7236fcd61c096bdf1154932c60ceeafb6c4c684fb339\n'.repeat(
      40,
    ),
    tokens: 2360,
  },
  base64: {
    text: 'q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJCrze8SNFZ4kA==\n'.repeat(
      40,
    ),
    tokens: 1840,
  },
  emoji: { text: '🚀🔥✅ done 🎉 '.repeat(100), tokens: 1402 },
} as const;
