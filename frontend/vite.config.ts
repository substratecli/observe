import { defineConfig } from 'vite'
import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'

// Brand assets live in the repo-root `brand/` dir (sibling to `frontend/`).
// Serving them via publicDir copies them into the build output so absolute
// URLs like `/logos/dark/s_on-ink.svg` resolve in both dev and production.
export default defineConfig({
  plugins: [react()],
  publicDir: fileURLToPath(new URL('../brand', import.meta.url)),
  server: {
    host: '0.0.0.0',
    proxy: {
      '/api': process.env.VITE_API_PROXY ?? 'http://localhost:8080',
    },
  },
})
