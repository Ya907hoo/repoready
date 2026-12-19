import { bindings, defineConfig } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'reporeadyd',
    compatibilityDate: '2026-12-16',
    entrypoint,
    assets: {
      runWorkerFirst: ['/api/*'],
    },
    env: {
      AI: bindings.ai({ dev: { remote: true } }),
      CACHE: bindings.kv({ id: 'b38edaa7c6cc49c5bae40ba3665f7fc4' }),
      GITHUB_TOKEN: bindings.secret(),
    },
  },
})
