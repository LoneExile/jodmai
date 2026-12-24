import { defineConfig } from 'vite';

/** The Worker as one file beside the server's, for setting it up without wrangler. */
export default defineConfig({
  build: {
    ssr: true,
    target: 'es2024',
    outDir: '../../dist',
    emptyOutDir: false,
    rolldownOptions: {
      input: { worker: 'src/index.ts' },
      external: ['cloudflare:email'],
    },
  },
  ssr: { noExternal: true, target: 'webworker' },
});
