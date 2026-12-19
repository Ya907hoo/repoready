import { Hono } from 'hono'
import { fetchRepoSnapshot, parseRepoUrl, RepoError } from './github.ts'

const app = new Hono<{ Bindings: Env }>()

app.get('/api/snapshot', async (c) => {
  const repoParam = c.req.query('repo') ?? ''
  try {
    const { owner, repo } = parseRepoUrl(repoParam)
    const snapshot = await fetchRepoSnapshot(owner, repo, c.env.GITHUB_TOKEN)
    return c.json(snapshot)
  } catch (err) {
    if (err instanceof RepoError) {
      return c.json({ error: err.message }, err.status as 400 | 403 | 404 | 429 | 502 | 504)
    }
    return c.json({ error: 'Failed to inspect repository.' }, 500)
  }
})

export default app
