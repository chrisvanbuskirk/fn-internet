import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    outDir: '../dist-ui',
    emptyOutDir: true,
    target: 'es2022',
    // Fonts stay files: the app's content security policy does not allow data: fonts.
    assetsInlineLimit: 0,
  },
});
