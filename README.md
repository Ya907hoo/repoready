# RepoReady

Paste a public GitHub repo link and get a ready-to-use README with setup steps in seconds, built entirely on Cloudflare.

**Live demo:** https://reporeadyd.nitya-ahlawat93.workers.dev

## The problem

Many GitHub projects have a missing, outdated or unclear README, so other developers can't tell what the project does or how to run it. Writing one by hand takes time, and developers often skip it.

## How it works

1. You paste a public GitHub repo URL.
2. A Cloudflare Worker fetches the file tree and the key files (manifest, entry point, config, `.env.example`) through the GitHub API.
3. Install, run, test and environment-variable details are extracted **in code**, not by the model.
4. Workers AI writes only the prose, grounded in those facts and the repo's own README.
5. Anything that can't be found is marked **Not detected** instead of guessed.
6. The page shows the rendered README with Copy and Download buttons.

## Why you can trust the output

- **Facts come from code, not the model.** Scripts, dependencies, ports and env variable *names* are parsed deterministically. Env variable values are never read.
- **Usage code is copied, not written.** The Usage block is taken verbatim from the repo's existing README when one exists.
- **Output is validated.** If the model leaks prompt text or returns nothing useful, a deterministic fallback README built from the extracted facts is used instead, and the page says so.
- **Sparse repos skip the AI.** A repo with no README and no manifest gets an honest, minimal README rather than an invented one.
- **Rendered safely.** Markdown is sanitized with DOMPurify before it is shown.

## Built on one platform

| Need | Cloudflare product |
| --- | --- |
| API and application logic | Workers (Hono) |
| README generation | Workers AI (Llama 3.1 8B) |
| Result cache and rate limiting | KV |
| Frontend hosting | Workers static assets |
| GitHub token | Worker secret |

There is no separate server, database, host or AI vendor.

## Tech stack

- TypeScript, Hono
- Cloudflare Workers, Workers AI, KV, static assets
- Vite with the Cloudflare plugin, `cf` CLI
- Plain HTML, CSS and JavaScript frontend
- marked and DOMPurify for safe Markdown rendering

## Prerequisites

- Node.js 18 or higher
- A Cloudflare account (the free plan works)
- A GitHub personal access token with no scopes (reads public repos; avoids the 60 requests/hour unauthenticated limit)

## Getting started

```bash
git clone https://github.com/Ya907hoo/repoready.git
cd repoready
npm install
```

Create a `.dev.vars` file in the project root (it is gitignored):

```
GITHUB_TOKEN=your_github_token_here
```

Create a KV namespace and put its id in `cloudflare.config.ts`:

```bash
npx wrangler kv namespace create CACHE
```

Run locally (Workers AI is connected remotely, so you need to be logged in to Cloudflare):

```bash
npm run dev
```

Open http://localhost:5173.

## Deploy

```bash
npx cf auth login
npx cf deploy --secrets-file .dev.vars
```

## Environment variables

| Name | Purpose |
| --- | --- |
| `GITHUB_TOKEN` | Read-only GitHub token used by the Worker to fetch public repo data |

## API

### `POST /api/readme`

Request body (max 1 KB):

```json
{ "repo": "https://github.com/owner/repo" }
```

Response:

```json
{
  "readme": "# ...",
  "facts": {},
  "missing": { "license": false, "tests": false, "envExample": true, "readme": false },
  "cached": false,
  "notice": "optional message when the fallback was used"
}
```

Errors return JSON with a clear message: invalid URL (400), repository not found or private (404), empty repository (422), too many requests (429).

### `GET /api/snapshot?repo=<url>`

Returns the raw repository snapshot used to build the README.

## Project structure

```
src/
  index.ts       Hono routes (POST /api/readme, GET /api/snapshot)
  github.ts      URL parsing, GitHub API calls, key-file selection
  extract.ts     Deterministic fact extraction
  prompt.ts      System prompt, user prompt, PROMPT_VERSION
  ai.ts          Workers AI call, validation, fallback README
  ratelimit.ts   Per-IP rate limiting in KV
public/
  index.html     Single-page UI
  style.css
  app.js
cloudflare.config.ts   Bindings (AI, KV, secret) and asset routing
vite.config.ts
```

## Limits and design notes

- Results are cached in KV for 7 days, keyed by prompt version, repo and commit SHA, so repeat requests cost no AI usage.
- Requests are limited to 10 per minute per IP to protect the free Workers AI quota.
- Only public repositories are supported.
- Each file sent to the model is size-capped, and key files are prioritized.
