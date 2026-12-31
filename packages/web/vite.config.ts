import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * The script that sets the theme before anything is painted runs ahead of the app, so it is a
 * file of its own, not part of the app's bundle. It is named by what is in it like the rest of
 * the build: the service worker keeps it, and no kept copy of it is ever stale.
 */
function themeBoot(): Plugin {
  const source = readFileSync(new URL('./src/theme-boot.js', import.meta.url), 'utf8');
  const hash = createHash('sha256').update(source).digest('base64url').slice(0, 8);
  const file = `assets/theme-${hash}.js`;
  return {
    name: 'theme-boot',
    apply: 'build',
    buildStart() {
      this.emitFile({ type: 'asset', fileName: file, source });
    },
    transformIndexHtml: (html) => html.replace('/src/theme-boot.js', `/${file}`),
  };
}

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
  plugins: [react(), tailwindcss(), themeBoot(), precache],
  // For development run the server with APP_URL=http://localhost:5173.
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
