import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Names the files of this build, for the service worker to keep. */
const precache: Plugin = {
  name: 'precache',
  generateBundle(_options, bundle) {
    // The older font format beside woff2 is for browsers that have no service worker.
    const files = Object.keys(bundle).filter((file) => /^assets\/.*\.(js|css|woff2)$/.test(file));
    const source = JSON.stringify(files.map((file) => `/${file}`));
    this.emitFile({ type: 'asset', fileName: 'precache.json', source });
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), precache],
  // For development run the server with APP_URL=http://localhost:5173.
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
