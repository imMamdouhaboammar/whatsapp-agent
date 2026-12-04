import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function port(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1024 || parsed > 65535) throw new Error('Invalid local pilot port');
  return parsed;
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: port(process.env.COORDINATOR_PILOT_UI_PORT, 43280),
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:' + port(process.env.COORDINATOR_DRAFT_PILOT_PORT, 4319),
        changeOrigin: false,
      },
    },
  },
});
