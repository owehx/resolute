import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// API_PORT lets parallel dev servers each talk to their own backend (default: the app on 8490).
const api = `http://127.0.0.1:${process.env.API_PORT ?? 8490}`

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: { '/api': { target: api, changeOrigin: true } },
  },
})
