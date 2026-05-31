import { midenVitePlugin } from '@miden-sdk/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [midenVitePlugin(), react()],
  assetsInclude: ['**/*.wasm'],
  optimizeDeps: { exclude: ['@miden-sdk/miden-sdk'] },
  build: { target: 'esnext' },
  worker: { format: 'es' },
  server: { port: 5174 },
});
