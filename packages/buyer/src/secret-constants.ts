export const SECRET_PLACEHOLDER = {
  prefix: 'GYBLOS_SECRET_',
  hexCharacters: 12,
} as const;

export const SECRET_LIMITS = {
  keyBytes: 32,
  sharedScopes: 128,
  minDigits: 2,
  minEntropyBits: 3,
  minPasswordEntropyBits: 2,
  minMixedCharacters: 10,
  charactersPerCaseChange: 3,
  minWordCharacters: 3,
  labelCharacters: 4,
  repeatedValues: 256,
  minRepeatedCharacters: 8,
  minRandomCharacters: 12,
  patternCharacters: 8192,
  keypairChecks: 512,
  commandCharacters: 4096,
  givenValues: 1024,
  givenCharacters: 8192,
  givenTotalCharacters: 524_288,
  restoredCharacters: 1_000_000,
  refusedCalls: 256,
  refusedCallBytes: 8192,
  refusedBytes: 262_144,
} as const;

export const HIDDEN_VALUES = {
  minCharacters: 6,
  maxCharacters: 1024,
  maxValues: 256,
  maxBytes: 65_536,
} as const;

export const SECRET_FILE_TOOLS: ReadonlySet<string> = new Set([
  'apply_diff',
  'apply_patch',
  'create_file',
  'create_new_file',
  'edit',
  'edit_existing_file',
  'edit_file',
  'insert_content',
  'insert_edit_into_file',
  'multi_edit',
  'multi_replace_string_in_file',
  'multiedit',
  'notebookedit',
  'patch',
  'replace',
  'replace_in_file',
  'replace_string_in_file',
  'search_and_replace',
  'search_replace',
  'single_find_and_replace',
  'str_replace_based_edit_tool',
  'str_replace_editor',
  'write',
  'write_file',
  'write_to_file',
]);

export const SECRET_FILE_TOOL = /(?:^|[_-])(?:write_file|edit_file)$/u;

export const SECRET_CONTENT_FIELDS: ReadonlySet<string> = new Set([
  'changes',
  'code',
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

export const SECRET_COMMAND_FIELDS: ReadonlySet<string> = new Set([
  'CommandLine',
  'cmd',
  'cmdline',
  'command',
  'commandLine',
  'command_line',
  'script',
]);

export const SECRET_COMMAND_NOTICE_START = 'Gyblos did not run';

export const SECRET_COMMAND_REFUSAL =
  "echo 'Gyblos did not run this command because it holds a hidden key. To write the key to a file, use a file tool, or apply_patch as the whole command. For any other use, read the key from a file or an environment variable.' && false";

export const SECRET_PEM: readonly RegExp[] = [
  /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----(?:(?!-----(?:BEGIN|END))[\s\S]){20,16384}-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----/gu,
  /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----(?:(?:\s|\\[nr]){1,12}(?:\d{1,6}[\t→|:] ?|[-+])?[A-Za-z0-9+/=]{40,80})+/gu,
];

export const SECRET_FORMATS: readonly RegExp[] = [
  /(?<![A-Za-z0-9](?<!\\[nrt]))(?:AKIA|ASIA)[A-Z2-7]{16}(?![A-Za-z0-9])/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))glpat-[A-Za-z0-9_-]{20,}/gu,
  /(?<![A-Za-z0-9_-](?<!\\[nrt]))sk-(?=[A-Za-z_-]{0,255}\d)[A-Za-z0-9_-]{32,}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))[rs]k_(?:live|test)_[A-Za-z0-9]{20,}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))whsec_[A-Za-z0-9+/=]{24,}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))AIza[A-Za-z0-9_-]{35}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))xox[abeprs]-[A-Za-z0-9-]{20,}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))npm_[A-Za-z0-9]{36}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))hf_[A-Za-z0-9]{30,}/gu,
  /(?<![A-Za-z0-9](?<!\\[nrt]))eyJ[A-Za-z0-9_-]{10,1024}\.eyJ[A-Za-z0-9_-]{10,8192}\.[A-Za-z0-9_-]{10,}/gu,
  /(?<=hooks\.slack\.com\/(?:services|workflows|triggers)\/)[A-Za-z0-9+/_-]{20,}/gu,
  /(?<=discord(?:app)?\.com\/api\/(?:v\d{1,2}\/)?webhooks\/)\d{15,22}\/[A-Za-z0-9_-]{50,100}/gu,
  /(?<![A-Za-z0-9+/](?<!\\[nrt]))(?:MI[IJK][A-Za-z0-9+/]{3}IBAzCC|MII[A-Za-z0-9+/]{3}IBADANBgkqhkiG9w0BAQEFAASC|MIGHAgEAMBMGByqGSM49AgEG|MC4CAQAwBQYDK2VwBCIEI)[A-Za-z0-9+/=]{40,}/gu,
];

const DISTINCT_STARTS = [
  'AGE-SECRET-KEY-',
  'CCIPAT_',
  'CLOJARS_',
  'EAAA',
  'FLWSECK_TEST-',
  'NRAK-',
  'PMAK-',
  'SG\\.',
  'SWMKEY-1-',
  'SWMTKN-1-',
  'aact_',
  'apify_api_',
  'bkua_',
  'cal_live_',
  'dckr_[op]at_',
  'dnkey-',
  'do[opr]_v1_',
  'dp\\.(?:ct|pt|st|sa|scim|audit)\\.',
  'duffel_(?:test|live)_',
  'figd_',
  'fio-u-',
  'gcntfy-',
  'glagent-',
  'glc_',
  'glcbt-',
  'gldt-',
  'glffct-',
  'glft-',
  'glimt-',
  'gloas-',
  'glptt-',
  'glrt-',
  'glsa_',
  'glsoat-',
  'gsk_',
  'hvb\\.',
  'hvs\\.',
  'lin_api_',
  'lsv2_[ps][tk]_',
  'nvapi-',
  'os_v2_app_',
  'pcsk_',
  'pdl_live_apikey_',
  'ph[cx]_',
  'polar_(?:at|oat|pat)_',
  'pplx-',
  'pscale_(?:oauth|pw|tkn)_',
  'pypi-AgE',
  'ramp_sec_',
  'rootly_',
  'rubygems_',
  'rzp_(?:test|live)_',
  'sb_secret_',
  'sbp_',
  'sgp_',
  'shippo_(?:test|live)_',
  'shp(?:at|ca|pa|ss)_',
  'sm_[aps]at_',
  'sntry[su]_',
  'tfp_',
  'tgp_v1_',
  'tskey-[a-z]{2,10}-',
  'tvly-',
  'vc[aikpr]_',
  'wandb_v1_',
  'xapp-1-',
  'xkeysib-',
  'xnd_(?:production|development)_',
  'xoxd-',
] as const;

const SHORT_STARTS = [
  'dapi',
  'fc-',
  'jina_',
  'key-',
  'napi_',
  'ntn_',
  'pul-',
  'r8_',
  're_',
  'rnd_',
  'rpa_',
  'xai-',
] as const;

export const SECRET_STARTS: readonly RegExp[] = [
  new RegExp(
    `(?<![A-Za-z0-9](?<!\\\\[nrt]))(?:${DISTINCT_STARTS.join('|')})[A-Za-z0-9_.~+/=-]{16,}(?<![.~/])`,
    'gu',
  ),
  new RegExp(
    `(?<![A-Za-z0-9_-](?<!\\\\[nrt]))(?:${SHORT_STARTS.join('|')})[A-Za-z0-9_]{30,}`,
    'gu',
  ),
];

export const SECRET_LOGIN =
  /([a-z][a-z0-9+.-]{1,20}:\/\/)([^\s:@/'"`<>\\]{0,80}:(?=[^\s@/]{0,255}[^A-Za-z\s@/])[^\s@/'"`<>\\]{8,4096})(?=@)/giu;

const KEY_LABEL =
  '(?:api|access|account|admin|aes|app|auth|azure|client|cookie|crypto|decryption|encryption|fernet|hmac|jwt|license|master|private|root|secret|service|session|shared|signing|storage|webhook)[ _-]?key|secret|token|credential|(?:_|\\b)(?:auth|sig)';
const PASSWORD_LABEL =
  '(?:password|passwd|passphrase|pwd|\\bpw|(?<!by|com|sur|tres)pass)';
const LABEL_END =
  '(?:[_-]?(?:base|value|val|string|b64|base64|hex|old|new|prod|live|dev|test|\\d{1,2}))?';
const GAP = '[^\\S\\n]{0,4}';
const ASSIGNED = `(?:["'\`)\\]*]{0,3}${GAP}(?::=|=>|[:=])\\*{0,2}${GAP}["'\`]?[^\\S\\n]?|["']?[^\\S\\n]{1,4}value=["']?|>)`;
const SAID =
  '(?:(?: for [^\\s:=]{1,40}(?: [^\\s:=]{1,40}){0,4}:| is:?| was:?|(?: is)? set to:?)[^\\S\\n]{1,4}["\'`]?)';
const FLAG = '--(?:[a-z]{1,16}-){0,3}';
const BARE = '[^\\s"\'`\\\\,;<>(){}[\\]]';
const PASSWORD_HEAD = `${PASSWORD_LABEL}${LABEL_END}(?:${ASSIGNED}|${SAID})`;

export const SECRET_FIELDS = {
  key: new RegExp(`(?:${KEY_LABEL})${LABEL_END}$`, 'iu'),
  password: new RegExp(`${PASSWORD_LABEL}${LABEL_END}$`, 'iu'),
  keyCharacters: 12,
  passwordCharacters: 6,
} as const;

export const SECRET_NAMED: readonly RegExp[] = [
  new RegExp(
    `((?:${KEY_LABEL})${LABEL_END}(?:${ASSIGNED}|${SAID}|["'],[^\\S\\n]?["']))(${BARE}{12,})`,
    'giu',
  ),
  new RegExp(
    `(${FLAG}(?:key|secret|token|credential)\\s{1,4}["']?)(${BARE}{12,})`,
    'giu',
  ),
  /((?:bearer|basic)\s{1,4})([A-Za-z0-9._~+/=-]{16,})/giu,
];

export const SECRET_PASSPHRASES: readonly RegExp[] = [
  new RegExp(`(passphrase(?:${ASSIGNED}|${SAID}))(${BARE}{12,})`, 'giu'),
];

export const SECRET_PASSWORDS: readonly RegExp[] = [
  ...['"', "'", '`'].map(
    (quote) =>
      new RegExp(
        `(${PASSWORD_HEAD}(?<=${quote}))([^\\s${quote}\\\\]{6,})(?=${quote})`,
        'giu',
      ),
  ),
  /(\b[A-Z0-9_]{0,40}(?:PASSWORD|PASSWD|PASSPHRASE|PWD|PASS)(?:_[A-Z0-9_]{1,20})?=)([^\s"'`\\]{6,})/gu,
  new RegExp(`(${PASSWORD_HEAD})(${BARE}{6,})`, 'giu'),
  new RegExp(
    `(${FLAG}(?:password|passwd|passphrase|pass)\\s{1,4}["']?)(${BARE}{6,})`,
    'giu',
  ),
  /(\bcurl\s(?:[^\n|;]{0,200}\s)?(?:-u|--user)[ =]["']?[^\s:"']{1,80}:)([^\s"'`\\]{6,})/gu,
];

export const SECRET_AFTER_AWS_ID =
  /((?<![A-Za-z0-9](?<!\\[nrt]))(?:AKIA|ASIA)[A-Z2-7]{16}(?![A-Za-z0-9])[^]{1,120}?(?<![A-Za-z0-9+/]))([A-Za-z0-9+/]{40})(?![A-Za-z0-9+/=])/gu;

export const SECRET_KEYPAIR = {
  base58:
    /(?<![A-Za-z0-9](?<!\\[nrt]))[1-9A-HJ-NP-Za-km-z]{86,88}(?![A-Za-z0-9])/gu,
  bytes: /\[\s{0,8}(?:\d{1,3}\s{0,8},\s{0,8}){63}\d{1,3}\s{0,8}\]/gu,
} as const;
