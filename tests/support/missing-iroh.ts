import { registerHooks } from 'node:module';

const binding = 'throw new Error("Cannot find native binding PRIVATE_VALUE");';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== '@number0/iroh') return next(specifier, context);
    return {
      url: 'data:text/javascript,' + encodeURIComponent(binding),
      shortCircuit: true,
    };
  },
});
