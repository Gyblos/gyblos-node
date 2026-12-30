export const SECRET_PLACEHOLDER = {
  prefix: 'GYBLOS_SECRET_',
  hexCharacters: 12,
} as const;

export const SECRET_LIMITS = {
  keyBytes: 32,
  minDigits: 2,
  minEntropyBits: 3,
  repeatedValues: 256,
  keypairChecks: 512,
} as const;

export const SECRET_FILE_TOOLS: ReadonlySet<string> = new Set([
  'apply_patch',
  'create_file',
  'edit',
  'edit_file',
  'multiedit',
  'notebookedit',
  'patch',
  'replace_in_file',
  'search_replace',
  'str_replace_based_edit_tool',
  'str_replace_editor',
  'write',
  'write_file',
  'write_to_file',
]);

export const SECRET_CONTENT_FIELDS: ReadonlySet<string> = new Set([
  'content',
  'contents',
  'diff',
  'file_text',
  'input',
  'insert_text',
  'new_source',
  'new_str',
  'new_string',
  'newString',
  'newText',
  'old_str',
  'old_string',
  'oldString',
  'oldText',
  'patch',
  'patchText',
  'replace',
  'search',
  'text',
]);

export const SECRET_PATCH_TOOLS: ReadonlySet<string> = new Set([
  'apply_patch',
  'patch',
]);

export const SECRET_PATCH_FIELDS: ReadonlySet<string> = new Set([
  'diff',
  'input',
  'patch',
  'patchText',
]);

export const SECRET_PEM: readonly RegExp[] = [
  /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----(?:(?!-----(?:BEGIN|END))[\s\S]){20,16384}-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----/gu,
  /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----(?:(?:\s|\\[nr]){1,12}(?:\d{1,6}[\t→|:] ?|[-+])?[A-Za-z0-9+/=]{40,80})+/gu,
];

export const SECRET_FORMATS: readonly RegExp[] = [
  /(?<![A-Za-z0-9](?<!\\[nrt]))(?:AKIA|ASIA)[A-Z2-7]{16}(?![A-Za-z0-9])/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{60,255})/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))glpat-[A-Za-z0-9_-]{20,255}/gu,
  /(?<![A-Za-z0-9_-](?<!\\[nrt]))sk-(?=[A-Za-z_-]{0,255}\d)[A-Za-z0-9_-]{32,255}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))[rs]k_(?:live|test)_[A-Za-z0-9]{20,255}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))whsec_[A-Za-z0-9+/=]{24,255}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))AIza[A-Za-z0-9_-]{35}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))xox[abeprs]-[A-Za-z0-9-]{20,255}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))npm_[A-Za-z0-9]{36}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))hf_[A-Za-z0-9]{30,255}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))eyJ[A-Za-z0-9_-]{10,1024}\.eyJ[A-Za-z0-9_-]{10,8192}\.[A-Za-z0-9_-]{10,4096}/gu,
];

export const SECRET_LOGIN =
  /([a-z][a-z0-9+.-]{1,20}:\/\/)([^\s:@/'"`<>\\]{0,80}:(?=[^\s@/]{0,255}[^A-Za-z\s@/])[^\s@/'"`<>\\]{8,256})(?=@)/giu;

export const SECRET_NAMED: readonly RegExp[] = [
  /((?:api|access|secret|private|signing|encryption)[_-]?key["']?\s{0,4}[:=]\s{0,4}["'`]?|(?:secret|token|password|passwd|credential)["']?\s{0,4}[:=]\s{0,4}["'`]?)([^\s"'`\\,;<>(){}[\]]{12,4096})/giu,
  /((?:bearer|basic)\s{1,4})([A-Za-z0-9._~+/=-]{16,4096})/giu,
];

export const SECRET_KEYPAIR = {
  base58:
    /(?<![A-Za-z0-9](?<!\\[nrt]))[1-9A-HJ-NP-Za-km-z]{86,88}(?![A-Za-z0-9])/gu,
  bytes: /\[\s{0,8}(?:\d{1,3}\s{0,8},\s{0,8}){63}\d{1,3}\s{0,8}\]/gu,
} as const;
