import { TOKEN_SAMPLES } from './token-samples';

export const TOKENIZERS = [
  'qwen',
  'deepseek',
  'mistral',
  'gpt-oss',
  'llama',
  'glm',
] as const;

export const TOKEN_COUNTS: Record<
  keyof typeof TOKEN_SAMPLES,
  { counts: number[]; credible: number; ceiling: number }
> = {
  code: { counts: [186, 194, 198, 186, 184, 184], credible: 362, ceiling: 472 },
  english: { counts: [95, 95, 95, 94, 95, 95], credible: 136, ceiling: 211 },
  spanish: {
    counts: [116, 119, 108, 100, 118, 111],
    credible: 206,
    ceiling: 337,
  },
  chinese: { counts: [86, 75, 128, 102, 110, 83], credible: 211, ceiling: 237 },
  russian: { counts: [111, 105, 98, 90, 100, 87], credible: 305, ceiling: 367 },
  hindi: { counts: [127, 74, 47, 37, 69, 138], credible: 182, ceiling: 356 },
  japanese: { counts: [40, 42, 48, 46, 45, 42], credible: 82, ceiling: 119 },
  korean: { counts: [34, 37, 28, 32, 33, 50], credible: 69, ceiling: 149 },
  arabic: { counts: [43, 39, 31, 34, 39, 44], credible: 111, ceiling: 201 },
  hebrew: { counts: [33, 40, 39, 34, 88, 88], credible: 122, ceiling: 161 },
  greek: { counts: [117, 63, 52, 54, 53, 57], credible: 162, ceiling: 252 },
  thai: { counts: [51, 34, 54, 38, 49, 100], credible: 129, ceiling: 317 },
  bengali: { counts: [133, 49, 51, 38, 152, 154], credible: 190, ceiling: 329 },
  amharic: {
    counts: [100, 144, 180, 137, 181, 181],
    credible: 198,
    ceiling: 198,
  },
  burmese: {
    counts: [193, 110, 71, 65, 244, 244],
    credible: 358,
    ceiling: 358,
  },
  sinhala: {
    counts: [101, 67, 187, 34, 128, 128],
    credible: 189,
    ceiling: 189,
  },
  odia: { counts: [182, 103, 240, 94, 225, 226], credible: 242, ceiling: 242 },
  kannada: { counts: [132, 84, 56, 51, 157, 157], credible: 177, ceiling: 242 },
  gujarati: {
    counts: [134, 84, 61, 48, 147, 147],
    credible: 166,
    ceiling: 227,
  },
  telugu: { counts: [152, 88, 62, 53, 170, 170], credible: 192, ceiling: 263 },
  punjabi: { counts: [114, 79, 61, 58, 129, 129], credible: 147, ceiling: 200 },
  malayalam: {
    counts: [123, 92, 59, 49, 147, 147],
    credible: 181,
    ceiling: 247,
  },
  csv: {
    counts: [2215, 1387, 2226, 1385, 1384, 1467],
    credible: 2307,
    ceiling: 2307,
  },
  svg: {
    counts: [1970, 1319, 1972, 1318, 1317, 1525],
    credible: 2210,
    ceiling: 2384,
  },
  hex: {
    counts: [1687, 1154, 1705, 1140, 1136, 1303],
    credible: 1767,
    ceiling: 1949,
  },
  base64: {
    counts: [1734, 1633, 1786, 1602, 1681, 1686],
    credible: 2309,
    ceiling: 2309,
  },
  uuids: {
    counts: [985, 724, 992, 718, 716, 790],
    credible: 1081,
    ceiling: 1109,
  },
  symbols: {
    counts: [798, 856, 852, 811, 792, 797],
    credible: 1200,
    ceiling: 1200,
  },
  json: {
    counts: [1951, 1608, 1953, 1678, 1678, 1749],
    credible: 2684,
    ceiling: 3005,
  },
  numbers: {
    counts: [3036, 1619, 3036, 1619, 1619, 2052],
    credible: 3036,
    ceiling: 3036,
  },
  arabicDigits: {
    counts: [5353, 4167, 3036, 3017, 3470, 5158],
    credible: 5353,
    ceiling: 5353,
  },
  persianDigits: {
    counts: [5353, 2730, 3036, 2780, 2584, 3028],
    credible: 5353,
    ceiling: 5353,
  },
  hindiDigits: {
    counts: [5353, 2987, 3036, 2688, 2987, 5353],
    credible: 5353,
    ceiling: 7670,
  },
  bengaliDigits: {
    counts: [5353, 2855, 3036, 2662, 5353, 5353],
    credible: 5353,
    ceiling: 7670,
  },
  tamilDigits: {
    counts: [5353, 5353, 5353, 5353, 5353, 5353],
    credible: 5353,
    ceiling: 7670,
  },
  thaiDigits: {
    counts: [5353, 3918, 5158, 4741, 4319, 5353],
    credible: 5353,
    ceiling: 7670,
  },
  pointedHebrew: {
    counts: [72, 42, 59, 48, 77, 77],
    credible: 80,
    ceiling: 108,
  },
  emoji: {
    counts: [192, 192, 276, 180, 240, 240],
    credible: 432,
    ceiling: 489,
  },
  letters: {
    counts: [1034, 1044, 1074, 979, 1024, 1024],
    credible: 1472,
    ceiling: 1792,
  },
  capitals: {
    counts: [1113, 1103, 1212, 1083, 1107, 1113],
    credible: 1966,
    ceiling: 2099,
  },
  mixedLetters: {
    counts: [1242, 1225, 1292, 1164, 1238, 1236],
    credible: 2099,
    ceiling: 2099,
  },
  joinedLatin: {
    counts: [281, 281, 561, 281, 281, 281],
    credible: 786,
    ceiling: 786,
  },
  joinedWords: {
    counts: [598, 599, 599, 399, 598, 598],
    credible: 934,
    ceiling: 934,
  },
  joinedCyrillic: {
    counts: [560, 440, 440, 400, 440, 440],
    credible: 674,
    ceiling: 674,
  },
  joinedHan: {
    counts: [400, 200, 200, 200, 400, 400],
    credible: 538,
    ceiling: 538,
  },
  capitalPairs: {
    counts: [400, 341, 560, 341, 380, 400],
    credible: 560,
    ceiling: 560,
  },
  carriageReturns: {
    counts: [240, 240, 240, 180, 240, 240],
    credible: 269,
    ceiling: 269,
  },
  emptyLines: {
    counts: [100, 150, 250, 150, 100, 100],
    credible: 309,
    ceiling: 309,
  },
  capitalisedCyrillic: {
    counts: [299, 398, 200, 200, 299, 299],
    credible: 415,
    ceiling: 415,
  },
  kana: { counts: [200, 400, 400, 400, 400, 400], credible: 449, ceiling: 449 },
  rareLetters: {
    counts: [120, 120, 200, 120, 160, 240],
    credible: 240,
    ceiling: 240,
  },
  composedHebrew: {
    counts: [200, 80, 120, 80, 100, 120],
    credible: 240,
    ceiling: 240,
  },
  blanks: {
    counts: [595, 769, 865, 552, 564, 595],
    credible: 985,
    ceiling: 1104,
  },
};
