import { cloudflare } from '@cloudflare/vite-plugin'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    cloudflare({
      remoteBindings: process.env.CF_REMOTE_BINDINGS !== 'false',
    }),
  ],
  build: {
    minify: true
  }
})
