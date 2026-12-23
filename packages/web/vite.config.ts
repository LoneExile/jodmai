import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // For development run the server with APP_URL=http://localhost:5173.
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
