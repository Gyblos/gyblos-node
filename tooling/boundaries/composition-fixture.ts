const ESBUILD_FIXTURE = {
  'node_modules/esbuild/package.json': JSON.stringify({
    name: 'esbuild',
    type: 'module',
    exports: { '.': './index.ts', './lib/main.js': './lib/main.js' },
  }),
  'node_modules/esbuild/index.ts':
    'export type BuildOptions = object;\nexport function build() {}\nexport function buildSync() {}\nexport function context() {}',
  'node_modules/esbuild/lib/main.js':
    'export function build() {}\nexport function buildSync() {}\nexport function context() {}',
};

export function sources(files: Record<string, string>): Record<string, string> {
  return { ...files, ...ESBUILD_FIXTURE };
}
