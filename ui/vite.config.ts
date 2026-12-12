import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        // Preserve the browser-facing Host for the API same-origin mutation guard.
        changeOrigin: false
      }
    }
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: /\/node_modules\/(react|react-dom|scheduler)\// },
            { name: 'vendor-astryx', test: /\/node_modules\/(@astryxdesign|@stylexjs)\// },
            { name: 'public-funnel', test: /\/ui\/src\/marketing\// },
            { name: 'vendor-radix', test: /\/node_modules\/(@radix-ui|@floating-ui)\// },
            // Keep each icon with its variants. Size-based splits can cycle through shared icon helpers.
            { name: 'vendor-lobe-icons-a-c', test: /\/node_modules\/@lobehub\/icons\/es\/[A-C][^/]*\// },
            { name: 'vendor-lobe-icons-d-f', test: /\/node_modules\/@lobehub\/icons\/es\/[D-F][^/]*\// },
            { name: 'vendor-lobe-icons-g-m', test: /\/node_modules\/@lobehub\/icons\/es\/[G-M][^/]*\// },
            { name: 'vendor-lobe-icons-n-s', test: /\/node_modules\/@lobehub\/icons\/es\/[N-S][^/]*\// },
            { name: 'vendor-lobe-icons-t-z', test: /\/node_modules\/@lobehub\/icons\/es\/[T-Z][^/]*\// },
          ],
        },
      },
    },
  },
});
