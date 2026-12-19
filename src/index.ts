import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { generateReadme, MODEL } from './ai.ts'
import { extractFacts, type ExtractedFacts } from './extract.ts'
import { fetchRepoSnapshot, parseRepoUrl, RepoError } from './github.ts'
import { checkIpRateLimit, getClientIp } from './ratelimit.ts'

const MAX_BODY_BYTES = 1024
const CACHE_TTL_SECONDS = 60 * 60 * 24 * 7 // 7 days

interface ReadmeMissingFlags {
  license: boolean
  tests: boolean
  envExample: boolean
  readme: boolean
}

interface CachedReadmeValue {
  readme: string
  facts: ExtractedFacts
  missing: ReadmeMissingFlags
}

const app = new Hono<{ Bindings: Env }>()

app.get('/api/snapshot', async (c) => {
  const repoParam = c.req.query('repo') ?? ''
  try {
    const { owner, repo } = parseRepoUrl(repoParam)
    const snapshot = await fetchRepoSnapshot(owner, repo, c.env.GITHUB_TOKEN)
    return c.json(snapshot)
  } catch (err) {
    if (err instanceof RepoError) {
      return c.json({ error: err.message }, err.status as ContentfulStatusCode)
    }
    return c.json({ error: 'Failed to inspect repository.' }, 500)
  }
})

app.get('/api/ai-test', async (c) => {
  try {
    const result = await c.env.AI.run(MODEL, {
      messages: [{ role: 'user', content: 'Say hello in 5 words' }],
    })
    return c.json(result)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return c.json({ error: message }, 500)
  }
})

app.post('/api/readme', async (c) => {
  const contentLength = c.req.header('content-length')
  if (contentLength && Number(contentLength) > MAX_BODY_BYTES) {
    return c.json({ error: 'Request body must be 1KB or smaller.' }, 413)
  }

  let rawBody: string
  try {
    rawBody = await c.req.text()
  } catch {
    return c.json({ error: 'Failed to read request body.' }, 400)
  }

  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return c.json({ error: 'Request body must be 1KB or smaller.' }, 413)
  }

  let parsedBody: unknown
  try {
    parsedBody = JSON.parse(rawBody)
  } catch {
    return c.json({ error: 'Invalid JSON request body.' }, 400)
  }

  if (
    !parsedBody ||
    typeof parsedBody !== 'object' ||
    Array.isArray(parsedBody) ||
    typeof (parsedBody as { repo?: unknown }).repo !== 'string' ||
    !(parsedBody as { repo: string }).repo.trim()
  ) {
    return c.json({ error: 'Request body must include a non-empty "repo" URL.' }, 400)
  }

  const repoInput = (parsedBody as { repo: string }).repo

  const ip = getClientIp(c.req.raw.headers)
  const limit = await checkIpRateLimit(c.env.CACHE, ip)
  if (!limit.allowed) {
    c.header('Retry-After', String(limit.retryAfterSeconds))
    return c.json(
      { error: 'Rate limit exceeded (10 requests per minute). Please wait a moment and try again.' },
      429,
    )
  }

  try {
    const { owner, repo } = parseRepoUrl(repoInput)
    const snapshot = await fetchRepoSnapshot(owner, repo, c.env.GITHUB_TOKEN)
    const cacheKey = `readme:${owner}/${repo}:${snapshot.treeSha}`

    if (c.env.CACHE) {
      try {
        const cached = await c.env.CACHE.get<CachedReadmeValue>(cacheKey, 'json')
        if (cached && typeof cached.readme === 'string') {
          return c.json({
            ...cached,
            cached: true,
          })
        }
      } catch {
        // Ignore transient KV read failures and regenerate
      }
    }

    const facts = extractFacts(snapshot)
    const missing: ReadmeMissingFlags = {
      license: !snapshot.hasLicense,
      tests: !snapshot.hasTests,
      envExample: !snapshot.hasEnvExample,
      readme: !snapshot.hasReadme,
    }

    const generated = await generateReadme(c.env.AI, snapshot, facts)
    const payload: CachedReadmeValue = {
      readme: generated.readme,
      facts,
      missing,
    }

    if (!generated.fallback && c.env.CACHE) {
      try {
        await c.env.CACHE.put(cacheKey, JSON.stringify(payload), {
          expirationTtl: CACHE_TTL_SECONDS,
        })
      } catch {
        // Ignore transient KV write failures
      }
    }

    return c.json({
      ...payload,
      ...(generated.notice ? { notice: generated.notice } : {}),
      cached: false,
    })
  } catch (err) {
    if (err instanceof RepoError) {
      return c.json({ error: err.message }, err.status as ContentfulStatusCode)
    }
    return c.json({ error: 'An unexpected error occurred while generating the README.' }, 500)
  }
})

export default app
