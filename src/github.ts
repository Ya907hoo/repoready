export class RepoError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'RepoError'
    this.status = status
  }
}

export interface RepoSnapshot {
  owner: string
  repo: string
  url: string
  defaultBranch: string
  description: string | null
  language: string | null
  topics: string[]
  license: string | null
  treeSha: string
  paths: string[]
  files: Record<string, string>
  hasTests: boolean
  hasEnvExample: boolean
  hasLicense: boolean
  hasReadme: boolean
  truncatedTree: boolean
}

interface GitHubRepoResponse {
  private?: boolean
  default_branch?: string
  description?: string | null
  language?: string | null
  topics?: string[]
  license?: {
    spdx_id?: string | null
    name?: string | null
  } | null
}

interface GitHubTreeItem {
  path?: string
  type?: string
  size?: number
}

interface GitHubTreeResponse {
  sha?: string
  truncated?: boolean
  tree?: GitHubTreeItem[]
}

const VALID_SEGMENT = /^[a-zA-Z0-9._-]+$/
const MAX_FETCH_FILES = 16
const MAX_FILE_BYTES = 24_000
const MAX_PATHS = 2000
const FETCH_TIMEOUT_MS = 10_000

const PRIORITY_FILES = [
  'package.json',
  'requirements.txt',
  'pyproject.toml',
  'setup.py',
  'setup.cfg',
  'Pipfile',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'go.mod',
  'Cargo.toml',
  'Gemfile',
  'composer.json',
  '.env.example',
  '.env.sample',
  '.env.template',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  'Makefile',
  'Procfile',
  'cloudflare.config.ts',
  'wrangler.toml',
  'wrangler.json',
  'wrangler.jsonc',
  'tsconfig.json',
  'vite.config.ts',
  'vite.config.js',
  'next.config.js',
  'next.config.mjs',
  'next.config.ts',
]

const ENTRY_CANDIDATES = [
  'src/index.ts',
  'src/index.js',
  'src/main.ts',
  'src/main.js',
  'src/app.ts',
  'src/app.js',
  'src/server.ts',
  'src/server.js',
  'index.ts',
  'index.js',
  'app.ts',
  'app.js',
  'server.ts',
  'server.js',
  'main.py',
  'app.py',
  'manage.py',
  'src/main.py',
  'src/app.py',
  'main.go',
  'cmd/main.go',
  'src/main.rs',
  'src/lib.rs',
]

export function parseRepoUrl(rawInput: string): { owner: string; repo: string } {
  const input = rawInput.trim()
  if (!input || input.length > 500) {
    throw new RepoError('Please enter a valid GitHub repository URL.', 400)
  }

  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    throw new RepoError('Invalid URL format. Example: https://github.com/owner/repo', 400)
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new RepoError('URL must start with https:// or http://.', 400)
  }

  const host = parsed.hostname.toLowerCase()
  if (host !== 'github.com' && host !== 'www.github.com') {
    throw new RepoError('Only public github.com repository URLs are supported.', 400)
  }

  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length < 2) {
    throw new RepoError('URL must include both owner and repository name.', 400)
  }

  if (segments.length > 2 && segments[2] !== 'tree' && segments[2] !== 'blob') {
    throw new RepoError('Please provide the root GitHub repository URL (https://github.com/owner/repo).', 400)
  }

  const owner = segments[0]
  const repo = segments[1].replace(/\.git$/i, '')

  if (
    !owner ||
    !repo ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..' ||
    !VALID_SEGMENT.test(owner) ||
    !VALID_SEGMENT.test(repo)
  ) {
    throw new RepoError('Invalid GitHub owner or repository name.', 400)
  }

  return { owner, repo }
}

function buildGitHubHeaders(accept: string, githubToken?: string): HeadersInit {
  const headers: Record<string, string> = {
    'User-Agent': 'RepoReady/1.0',
    Accept: accept,
  }
  const token = githubToken?.trim()
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }
  return headers
}

function checkGitHubErrorStatus(res: Response, context: string): never {
  const remaining = res.headers.get('x-ratelimit-remaining')
  if (res.status === 429 || (res.status === 403 && remaining === '0')) {
    const resetHeader = res.headers.get('x-ratelimit-reset')
    let waitNote = ''
    if (resetHeader) {
      const resetMs = Number(resetHeader) * 1000
      const mins = Math.max(1, Math.ceil((resetMs - Date.now()) / 60_000))
      if (Number.isFinite(mins)) {
        waitNote = ` Reset in about ${mins} minute${mins === 1 ? '' : 's'}.`
      }
    }
    throw new RepoError(
      `GitHub API rate limit exceeded.${waitNote} Configure GITHUB_TOKEN for higher limits.`,
      429,
    )
  }
  if (res.status === 404) {
    if (context === 'fetching repository file tree') {
      throw new RepoError('Repository is empty or has no commits yet.', 400)
    }
    throw new RepoError('Repository not found or is private.', 404)
  }
  if (res.status === 403) {
    throw new RepoError('Access denied by GitHub API.', 403)
  }
  if (res.status === 409) {
    throw new RepoError('Repository is empty or has no commits yet.', 400)
  }
  throw new RepoError(`GitHub API error while ${context} (HTTP ${res.status}).`, 502)
}

async function fetchGitHubJson<T>(url: string, context: string, githubToken?: string): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, {
      headers: buildGitHubHeaders('application/vnd.github+json', githubToken),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new RepoError('GitHub API request timed out. Please try again.', 504)
    }
    throw new RepoError('Failed to reach GitHub API.', 502)
  }

  if (!res.ok) {
    checkGitHubErrorStatus(res, context)
  }

  return (await res.json()) as T
}

function encodeGitPath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

async function fetchRawFile(
  owner: string,
  repo: string,
  branch: string,
  path: string,
): Promise<string | null> {
  const url = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeGitPath(branch)}/${encodeGitPath(path)}`
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'RepoReady/1.0' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (!res.ok) return null

    const contentLength = res.headers.get('content-length')
    if (contentLength && Number(contentLength) > 512_000) {
      return null
    }

    const text = await res.text()
    // Skip obvious binary payloads
    if (text.includes('\u0000')) return null
    return text.length > MAX_FILE_BYTES ? text.slice(0, MAX_FILE_BYTES) : text
  } catch {
    return null
  }
}

function selectKeyPaths(blobPaths: string[]): string[] {
  const pathSet = new Set(blobPaths)
  const selected: string[] = []
  const seen = new Set<string>()

  const add = (p: string) => {
    if (!seen.has(p) && pathSet.has(p) && selected.length < MAX_FETCH_FILES) {
      seen.add(p)
      selected.push(p)
    }
  }

  for (const candidate of PRIORITY_FILES) {
    add(candidate)
  }

  // Include root README if present so the prompt can reference description and features
  const existingReadme = blobPaths.find((p) => /^readme(\.(md|markdown|txt|rst))?$/i.test(p))
  if (existingReadme) add(existingReadme)

  // Pick nested env example if none at root
  if (!selected.some((p) => /\.env\.(example|sample|template)$/i.test(p))) {
    const nestedEnv = blobPaths.find((p) => /(^|\/)\.env\.(example|sample|template)$/i.test(p))
    if (nestedEnv) add(nestedEnv)
  }

  let entryCount = 0
  for (const candidate of ENTRY_CANDIDATES) {
    if (entryCount >= 3) break
    if (pathSet.has(candidate)) {
      add(candidate)
      entryCount++
    }
  }

  return selected
}

export async function fetchRepoSnapshot(
  owner: string,
  repo: string,
  githubToken?: string,
): Promise<RepoSnapshot> {
  const repoUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  const repoData = await fetchGitHubJson<GitHubRepoResponse>(repoUrl, 'fetching repository metadata', githubToken)

  if (repoData.private) {
    throw new RepoError('Private repositories are not supported.', 404)
  }

  const defaultBranch = repoData.default_branch?.trim()
  if (!defaultBranch) {
    throw new RepoError('Repository is empty or has no default branch.', 400)
  }

  const treeUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(defaultBranch)}?recursive=1`
  const treeData = await fetchGitHubJson<GitHubTreeResponse>(treeUrl, 'fetching repository file tree', githubToken)

  const rawItems = treeData.tree ?? []
  const blobPaths = rawItems
    .filter((item): item is { path: string; type: string; size?: number } =>
      typeof item.path === 'string' && item.type === 'blob',
    )
    .map((item) => item.path)

  if (blobPaths.length === 0 || !treeData.sha) {
    throw new RepoError('Repository is empty.', 400)
  }

  const paths = blobPaths.slice(0, MAX_PATHS)
  const keyPaths = selectKeyPaths(blobPaths)

  const fileEntries = await Promise.all(
    keyPaths.map(async (path) => {
      const content = await fetchRawFile(owner, repo, defaultBranch, path)
      return content !== null ? ([path, content] as const) : null
    }),
  )

  const files: Record<string, string> = {}
  for (const entry of fileEntries) {
    if (entry) {
      files[entry[0]] = entry[1]
    }
  }

  const rawSpdx = repoData.license?.spdx_id
  const license =
    rawSpdx && rawSpdx !== 'NOASSERTION'
      ? rawSpdx
      : repoData.license?.name && repoData.license.name !== 'Other'
        ? repoData.license.name
        : null

  const hasLicense =
    license !== null ||
    blobPaths.some((p) => /^(license|licence|copying)(\.(md|markdown|txt|rst))?$/i.test(p))
  const hasReadme = blobPaths.some((p) => /^readme(\.(md|markdown|txt|rst))?$/i.test(p))
  const hasEnvExample = blobPaths.some((p) => /(^|\/)\.env\.(example|sample|template)$/i.test(p))
  const hasTests = blobPaths.some(
    (p) =>
      /(^|\/)(tests?|__tests__|specs?)\//i.test(p) ||
      /\.(test|spec)\.[a-z0-9]+$/i.test(p) ||
      /(^|\/)test_[^/]+\.py$/i.test(p) ||
      /_test\.go$/i.test(p),
  )

  return {
    owner,
    repo,
    url: `https://github.com/${owner}/${repo}`,
    defaultBranch,
    description: repoData.description?.trim() || null,
    language: repoData.language?.trim() || null,
    topics: Array.isArray(repoData.topics) ? repoData.topics.filter((t): t is string => typeof t === 'string') : [],
    license,
    treeSha: treeData.sha,
    paths,
    files,
    hasTests,
    hasEnvExample,
    hasLicense,
    hasReadme,
    truncatedTree: Boolean(treeData.truncated) || blobPaths.length > MAX_PATHS,
  }
}
