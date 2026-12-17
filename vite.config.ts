import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { serverPlugins } from './serverPlugins.ts';

export default defineConfig({
  plugins: [react(), ...serverPlugins()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: { react: ['react', 'react-dom/client'] },
      },
    },
  },
  server: { host: '127.0.0.1', port: 5184, strictPort: true },
  preview: { host: '127.0.0.1', strictPort: true },
});
