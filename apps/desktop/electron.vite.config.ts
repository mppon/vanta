import { fileURLToPath } from 'node:url'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        // 裸模块保持外部引用，由运行时 Node 解析，避免把 Provider SDK 打包进主进程。
        external: [/^[^./]/]
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('src/renderer/src', import.meta.url))
      }
    },
    plugins: [react(), tailwindcss()],
    root: fileURLToPath(new URL('src/renderer', import.meta.url))
  }
})
