import { defineConfig } from 'vite'

export default defineConfig({
  root: '.',
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
  server: {
    port: 5173, // Vite's default, but we can change it
    open: true, // opens browser automatically
  },
})