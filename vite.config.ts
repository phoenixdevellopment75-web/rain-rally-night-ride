import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 3500,
    assetsInlineLimit: 0,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'three-core', test: /node_modules[\\/]three[\\/](build|src)[\\/]/ },
            { name: 'three-addons', test: /node_modules[\\/]three[\\/]examples[\\/]/ },
            { name: 'rapier-wasm', test: /node_modules[\\/]@dimforge[\\/]rapier3d-compat[\\/]/ },
          ],
        },
      },
    },
  },
  optimizeDeps: {
    exclude: ['@dimforge/rapier3d-compat'],
  },
});
