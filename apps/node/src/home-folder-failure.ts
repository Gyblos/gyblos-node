const FOLDER_CODES: ReadonlySet<string> = new Set([
  'EACCES',
  'EPERM',
  'EROFS',
  'ENOTDIR',
]);
const SPAWN = 'spawn';

export function homeFolderFailure(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const { code, path, syscall }: NodeJS.ErrnoException = error;
  if (!code || path === undefined || syscall?.startsWith(SPAWN))
    return undefined;
  if (!FOLDER_CODES.has(code)) return undefined;
  return `this account cannot use the Gyblos home folder (${code}); check that it belongs to this account`;
}
