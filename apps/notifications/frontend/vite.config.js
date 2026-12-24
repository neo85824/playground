import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/notifications/',
  plugins: [react()],
  resolve: { alias: { '@shared': fileURLToPath(new URL('../../shared', import.meta.url)) } },
  server: {
    fs: { allow: ['../../..'] },
    proxy: {
      '/api': 'http://localhost:3002',
      // Fonts, their rules and the theme script come from the server.
      '/shared/fonts': 'http://localhost:3002',
      '/shared/js/theme.js': 'http://localhost:3002',
    },
  },
});
