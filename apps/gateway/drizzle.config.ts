import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/edge/schema.ts',
  out: './migrations',
  migrations: { prefix: 'index' },
  breakpoints: false,
});
