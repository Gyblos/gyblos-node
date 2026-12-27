const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS = '0123456789';
const HEX = `${DIGITS}abcdef`;
const BASE64 = `${LETTERS.toUpperCase()}${LETTERS}${DIGITS}+/`;

function draw(seed: number) {
  let state = seed;
  const below = (limit: number) => {
    state = (state * 48271) % 2147483647;
    return state % limit;
  };
  const text = (set: string, length: number) =>
    Array.from({ length }, () => set[below(set.length)]).join('');
  return { below, text };
}
const lines = (count: number, line: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => line(index)).join('\n');

function csv() {
  const { below, text } = draw(11);
  return `id,date,country,quantity,unit_price,total\n${lines(60, (index) => {
    const quantity = 1 + below(40);
    const price = 100 + below(90_000);
    const day = String(1 + below(28)).padStart(2, '0');
    return `${10_000 + index},2026-0${1 + below(9)}-${day},${text(LETTERS.toUpperCase(), 2)},${quantity},${(price / 100).toFixed(2)},${((price * quantity) / 100).toFixed(2)}`;
  })}`;
}
function svg() {
  const { below } = draw(23);
  const at = () => (below(24_000) / 1000).toFixed(3);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n${lines(
    24,
    () =>
      `  <path d="M${at()} ${at()}c${at()}-${at()} ${at()} ${at()} ${at()} ${at()}L${at()} ${at()}z" fill="#${draw(1 + below(9999)).text(HEX, 6)}"/>`,
  )}\n</svg>`;
}
function json() {
  const { below, text } = draw(37);
  return JSON.stringify(
    Array.from({ length: 24 }, (_, id) => ({
      id,
      key: text(HEX, 12),
      open: below(2) === 1,
      amount: String(below(9_000_000)),
      tags: ['paid', 'free'].slice(below(2)),
      box: [below(100), below(100), below(100)],
    })),
    null,
    2,
  );
}
const numbers = () => {
  const { below } = draw(41);
  return lines(60, () =>
    Array.from({ length: 6 }, () => (below(2_000_000) / 1000).toFixed(3)).join(
      ' ',
    ),
  );
};
const uuids = () => {
  const { text } = draw(61);
  return lines(30, () =>
    [8, 4, 4, 4, 12].map((size) => text(HEX, size)).join('-'),
  );
};
const digits = (zero: string) =>
  numbers().replace(/\d/g, (digit) =>
    String.fromCharCode(zero.charCodeAt(0) + Number(digit)),
  );
const words = (set: string, seed: number) => {
  const { text } = draw(seed);
  return Array.from({ length: 300 }, () => text(set, 6)).join(' ');
};

const CODE = `import { createHash } from 'node:crypto';

export async function readBody(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of request) {
    received += chunk.length;
    if (received > limit) throw new RangeError('BODY_TOO_LARGE');
    chunks.push(Buffer.from(chunk));
  }
  const body = Buffer.concat(chunks);
  const digest = createHash('sha256').update(body).digest('hex');
  return { digest, value: JSON.parse(body.toString('utf8')) };
}

class RetryQueue<T extends { id: string }> {
  private readonly waiting = new Map<string, T>();
  push(item: T) {
    if (this.waiting.has(item.id)) return false;
    this.waiting.set(item.id, item);
    return true;
  }
}
`;

export const TOKEN_SAMPLES = {
  code: CODE,
  english:
    'Selling the output of a model is simple to describe and hard to do well. The buyer sends a question, the seller runs it on its own machine, and both keep a signed record of what was asked, what was delivered and what it cost. If the connection drops halfway, the buyer pays only for the part that arrived. Nobody has to trust a central company, but everyone can check the numbers afterwards.\n\nThe interesting part is how two strangers agree on a count.',
  spanish:
    'Vender la salida de un modelo es fácil de explicar y difícil de hacer bien. Quien compra envía una pregunta, quien vende la responde en su propia máquina, y ambos guardan un registro firmado de lo que se pidió, lo que se entregó y cuánto costó. Si la conexión se corta a la mitad, solo se paga la parte que llegó. Nadie necesita confiar en una empresa central, pero todos pueden revisar los números después.\n\n¿Cómo se ponen de acuerdo dos desconocidos?',
  chinese:
    '出售模型的输出说起来简单，做好却很难。买方发送一个问题，卖方在自己的机器上运行，双方都保存一份签名记录，写明问了什么、交付了什么以及花了多少钱。如果连接中途断开，买方只为已经收到的部分付款。没有人需要信任一家中心公司，但是每个人事后都可以核对这些数字。\n\n有趣的是，两个陌生人如何就数量达成一致。',
  russian:
    'Продавать вывод модели легко объяснить и трудно сделать хорошо. Покупатель отправляет вопрос, продавец выполняет его на своей машине, и оба хранят подписанную запись о том, что было запрошено, что доставлено и сколько это стоило. Если соединение оборвётся на середине, оплачивается только полученная часть. Никому не нужно доверять центральной компании, но каждый может потом проверить числа.',
  hindi:
    'खरीदार एक प्रश्न भेजता है और विक्रेता अपनी मशीन पर उसका उत्तर देता है। यदि बीच में संपर्क टूट जाए, तो केवल मिले हुए भाग का भुगतान होता है।',
  japanese:
    '買い手が質問を送り、売り手は自分のコンピューターで答えます。途中で接続が切れた場合は、受け取った分だけを支払います。',
  korean:
    '구매자가 질문을 보내면 판매자는 자신의 컴퓨터에서 답합니다. 중간에 연결이 끊기면 받은 부분만 지불합니다.',
  arabic:
    'يرسل المشتري سؤالا ويجيب عنه البائع على جهازه الخاص. إذا انقطع الاتصال في المنتصف، يدفع فقط ثمن الجزء الذي وصل.',
  hebrew:
    'הקונה שולח שאלה והמוכר עונה עליה במחשב שלו. אם החיבור נקטע באמצע, משלמים רק על החלק שהגיע.',
  greek:
    'Ο αγοραστής στέλνει μια ερώτηση και ο πωλητής την απαντά στον δικό του υπολογιστή. Αν η σύνδεση κοπεί, πληρώνεται μόνο το μέρος που έφτασε.',
  thai: 'ผู้ซื้อส่งคำถามและผู้ขายตอบบนเครื่องของตนเอง ถ้าการเชื่อมต่อขาดกลางทาง จะจ่ายเฉพาะส่วนที่ได้รับแล้วเท่านั้น',
  bengali:
    'ক্রেতা একটি প্রশ্ন পাঠায় এবং বিক্রেতা নিজের যন্ত্রে তার উত্তর দেয়। মাঝপথে সংযোগ কেটে গেলে শুধু পাওয়া অংশের দাম দিতে হয়।',
  amharic:
    'ገዢው ጥያቄ ይልካል ሻጩም በራሱ ኮምፒውተር ላይ ይመልሳል። ግንኙነቱ መሃል ላይ ከተቋረጠ የደረሰው ክፍል ብቻ ይከፈላል።',
  burmese:
    'ဝယ်သူက မေးခွန်းတစ်ခု ပို့ပြီး ရောင်းသူက သူ့ကွန်ပျူတာပေါ်မှာ ဖြေသည်။ ချိတ်ဆက်မှု ပြတ်သွားလျှင် ရရှိသည့် အပိုင်းကိုသာ ပေးချေသည်။',
  sinhala: 'ගැනුම්කරු ප්‍රශ්නයක් යවන අතර විකුණුම්කරු තම පරිගණකයෙන් පිළිතුරු දෙයි.',
  odia: 'ସ୍ପେନ୍, ଚିଲି, ବ୍ରାଜିଲ୍, ଜର୍ମାନୀ, ଫ୍ରାନ୍ସ, ଇଟାଲୀ, ରୁଷିଆ, ଚୀନ୍‌, ଜାପାନ, ଭାରତ, ଦକ୍ଷିଣ କୋରିଆ, ଇଜିପ୍ଟ',
  kannada:
    'ಸ್ಪೇನ್, ಚಿಲಿ, ಬ್ರೆಜಿಲ್, ಜರ್ಮನಿ, ಫ್ರಾನ್ಸ್, ಇಟಲಿ, ರಷ್ಯಾ, ಚೀನಾ, ಜಪಾನ್, ಭಾರತ, ದಕ್ಷಿಣ ಕೊರಿಯಾ, ಈಜಿಪ್ಟ್',
  gujarati:
    'સ્પેન, ચિલી, બ્રાઝિલ, જર્મની, ફ્રાંસ, ઇટાલી, રશિયા, ચીન, જાપાન, ભારત, દક્ષિણ કોરિયા, ઇજિપ્ત',
  telugu:
    'స్పెయిన్, చిలీ, బ్రెజిల్, జర్మనీ, ఫ్రాన్స్‌, ఇటలీ, రష్యా, చైనా, జపాన్, భారతదేశం, దక్షిణ కొరియా, ఈజిప్ట్',
  punjabi:
    'ਸਪੇਨ, ਚਿਲੀ, ਬ੍ਰਾਜ਼ੀਲ, ਜਰਮਨੀ, ਫ਼ਰਾਂਸ, ਇਟਲੀ, ਰੂਸ, ਚੀਨ, ਜਪਾਨ, ਭਾਰਤ, ਦੱਖਣੀ ਕੋਰੀਆ, ਮਿਸਰ',
  malayalam:
    'സ്‌പെയിൻ, ചിലി, ബ്രസീൽ, ജർമ്മനി, ഫ്രാൻസ്, ഇറ്റലി, റഷ്യ, ചൈന, ജപ്പാൻ, ഇന്ത്യ, ദക്ഷിണകൊറിയ, ഈജിപ്ത്',
  csv: csv(),
  svg: svg(),
  hex: lines(30, (index) => draw(index + 51).text(HEX, 64)),
  base64: lines(30, (index) => draw(index + 91).text(BASE64, 76)),
  uuids: uuids(),
  symbols: draw(67).text('{}[]()<>;:,.!?&|^%$#@*+-=/~', 1200),
  json: json(),
  numbers: numbers(),
  arabicDigits: digits('٠'),
  persianDigits: digits('۰'),
  hindiDigits: digits('०'),
  bengaliDigits: digits('০'),
  tamilDigits: digits('௦'),
  thaiDigits: digits('๐'),
  pointedHebrew: 'בְּרֵאשִׁית בָּרָא אֱלֹהִים אֵת הַשָּׁמַיִם וְאֵת הָאָרֶץ',
  emoji: '🚀 done ✅, next step 🔥🔥 → deploy 🎉\n'.repeat(12),
  letters: words(LETTERS, 7),
  capitals: words(LETTERS.toUpperCase(), 8),
  mixedLetters: words(LETTERS + LETTERS.toUpperCase(), 9),
  joinedLatin: `${'awk'.repeat(7)} `.repeat(40),
  joinedWords: 'maybe'.repeat(200),
  joinedCyrillic: 'ыпипи ынини апапа '.repeat(40),
  joinedHan: '回答'.repeat(200),
  capitalPairs: 'VYWYZOZBZOYEHYZOYEHYCZVYUZNX'.repeat(20),
  carriageReturns: 'uno\r\r\rdos\r\r\r'.repeat(30),
  emptyLines: `a${'\n'.repeat(14)}`.repeat(50),
  capitalisedCyrillic: 'Него'.repeat(100),
  kana: 'ぴ'.repeat(200),
  rareLetters: 'þÿ÷'.repeat(40),
  composedHebrew: '\ufb2c\ufb2d'.repeat(20),
  blanks: draw(13).text(' \t\n\r', 1200),
} as const;
