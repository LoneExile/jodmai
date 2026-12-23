import { defineConfig } from 'vite';

/** The server and its command as single files, with their dependencies inside. */
export default defineConfig({
  build: {
    ssr: true,
    target: 'node26',
    outDir: '../../dist',
    emptyOutDir: true,
    rolldownOptions: {
      // The reader thread is started from its own file, beside the others.
      input: {
        server: 'src/main.ts',
        cli: 'src/cli.ts',
        'reader-worker': 'src/mail/reader-worker.ts',
      },
      output: { chunkFileNames: 'chunk-[name]-[hash].js' },
      // An optional native driver that is never installed.
      external: ['pg-native'],
    },
  },
  ssr: { noExternal: true },
});
