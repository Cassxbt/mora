import { defineConfig } from 'vite'

export default defineConfig({
  // Relative paths: served at /lens/ when hosted, from the package root on the glasses.
  base: './',
  server: { host: true, port: 5173 },
  build: { target: 'esnext' },
})
