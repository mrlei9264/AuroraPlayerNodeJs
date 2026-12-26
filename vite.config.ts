import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react()],
  // This locally patched custom element must not outlive its dependency source
  // in Vite's prebundle cache across development restarts.
  optimizeDeps: { exclude: ['electron-mpv-video/renderer'] },
  server: {
    host: '127.0.0.1',
    port: 5173
  },
  build: {
    outDir: resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    target: 'chrome130',
    rollupOptions: {
      output: {
        assetFileNames: asset => asset.names.includes('app_icon.png') ? 'app_icon.png' : 'assets/[name]-[hash][extname]',
        manualChunks: {
          react: ['react', 'react-dom/client'],
          motion: ['motion/react'],
          glass: ['@glass-sdk/liquid-glass']
        }
      }
    },
    sourcemap: false
  }
})
