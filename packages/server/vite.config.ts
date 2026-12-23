import { defineConfig } from 'vite';

/** The server and its command as single files, with their dependencies inside. */
export default defineConfig({
  build: {
    ssr: true,
    target: 'node26',
    outDir: '../../dist',
    emptyOutDir: true,
    rolldownOptions: {
      input: { server: 'src/main.ts', cli: 'src/cli.ts' },
      // An optional native driver that is never installed.
      external: ['pg-native'],
    },
  },
  ssr: { noExternal: true },
});
