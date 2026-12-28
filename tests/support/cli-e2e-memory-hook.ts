import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const memory = new URL('./cli-e2e-memory.ts', import.meta.url).href;
const child = pathToFileURL(process.argv[1]!).href;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== '@gyblos/runtime/memory') return next(specifier, context);
    if (context.parentURL === memory)
      return next(specifier, { ...context, parentURL: child });
    return { url: memory, shortCircuit: true };
  },
});
