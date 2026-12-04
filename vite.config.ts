import { defineConfig } from 'vite'
import { cubeCanvasServer } from './src/server/vite-plugin.ts'

export default defineConfig({
  root: '.',
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
  plugins: [
    // Serves the state server (/op, /stream, /state, /api) on the dev server.
    // Pass a DARKMATTER_DATA path to persist the cube state to a file.
    cubeCanvasServer({ dataFile: process.env.DARKMATTER_DATA || null }),
  ],
  server: {
    port: 5173, // Vite's default, but we can change it
    open: true, // opens the browser at / (the SPA page)
  },
})
