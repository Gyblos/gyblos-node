const CODE = `export async function readBody(request: IncomingMessage, signal: AbortSignal) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    signal.throwIfAborted();
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
`;

export const SAMPLES = {
  code: { text: CODE.repeat(20), tokens: 1300 },
  numbered: {
    text: CODE.split('\n')
      .map((line, index) => `${index + 100}\t${line}`)
      .join('\n')
      .repeat(20),
    tokens: 1880,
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
    tokens: 721,
  },
  chinese: {
    text: '今天我们讨论如何购买和出售推理服务以及验证结果的方法。'.repeat(40),
    tokens: 520,
  },
  json: {
    text: '{"id":"a1b2c3d4","amount":"1048576","open":true,"nested":{"x":[1,2,3]}}\n'.repeat(
      40,
    ),
    tokens: 1480,
  },
  hex: {
    text: '9205548d0a5cec43637b7236fcd61c096bdf1154932c60ceeafb6c4c684fb339\n'.repeat(
      40,
    ),
    tokens: 2240,
  },
  base64: {
    text: 'q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJCrze8SNFZ4kA==\n'.repeat(
      40,
    ),
    tokens: 1840,
  },
  emoji: { text: '🚀🔥✅ done 🎉 '.repeat(100), tokens: 899 },
} as const;
