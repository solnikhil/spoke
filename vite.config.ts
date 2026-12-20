import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { serverPlugins } from './serverPlugins.ts';

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...serverPlugins(loadEnv(mode, process.cwd(), 'SPOKE_T3_MCP_URL').SPOKE_T3_MCP_URL)],
  build: {
    rollupOptions: {
      output: {
        manualChunks: { react: ['react', 'react-dom/client'] },
      },
    },
  },
  server: { host: '127.0.0.1', port: 5184, strictPort: true },
  preview: { host: '127.0.0.1', strictPort: true },
}));
