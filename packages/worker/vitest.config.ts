import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    // Run in the Workers runtime itself, with a bucket and a send binding of its own.
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: { email: { send_email: [{ name: 'ALERT' }] } },
    }),
  ],
  test: { name: 'worker' },
});
