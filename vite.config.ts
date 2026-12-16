import { existsSync, readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Use the same host aliases for pasted links and locally packaged extensions.
const hostsFile = 'extension-hosts.local.json'
const hosts = existsSync(hostsFile) ? JSON.parse(readFileSync(hostsFile, 'utf8')) : []

export default defineConfig({
  define: { 'import.meta.env.RIFFTAKE_HOSTS': JSON.stringify(hosts) },
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    proxy: { '/api': 'http://127.0.0.1:8787' },
    watch: { ignored: ['**/.venv*/**'] },
  },
})
