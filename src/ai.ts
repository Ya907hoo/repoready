import type { ExtractedFacts } from './extract.ts'
import type { RepoSnapshot } from './github.ts'
import { buildUserPrompt, MODEL, SYSTEM_PROMPT } from './prompt.ts'

export { MODEL }

const AI_TIMEOUT_MS = 25_000

export interface ReadmeGenerationResult {
  readme: string
  fallback: boolean
  notice?: string
}

class AiTimeoutError extends Error {
  constructor() {
    super('AI generation timed out after 25 seconds.')
    this.name = 'AiTimeoutError'
  }
}

export function stripMarkdownFences(raw: string): string {
  let text = raw.trim()
  const fenceMatch = text.match(/^```(?:markdown|md)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i)
  if (fenceMatch?.[1]) {
    text = fenceMatch[1].trim()
  }
  return text
}

function renderPrerequisites(facts: ExtractedFacts): string {
  const items: string[] = []
  if (facts.engines) {
    for (const eng of facts.engines) items.push(`- ${eng}`)
  }
  if (facts.packageManager) {
    items.push(`- Package manager: \`${facts.packageManager}\``)
  }
  if (facts.dockerInfo) {
    items.push(`- ${facts.dockerInfo}`)
  }
  return items.length > 0 ? items.join('\n') : 'Not detected'
}

function renderInstallation(facts: ExtractedFacts): string {
  if (!facts.installCommand) return 'Not detected'
  return ['```bash', facts.installCommand, '```'].join('\n')
}

function renderRunningLocally(facts: ExtractedFacts): string {
  const cmds: string[] = []
  if (facts.devCommand) cmds.push(`# Development\n${facts.devCommand}`)
  if (facts.startCommand && facts.startCommand !== facts.devCommand) {
    cmds.push(`# Start\n${facts.startCommand}`)
  }
  if (facts.buildCommand) cmds.push(`# Build\n${facts.buildCommand}`)
  if (facts.runHints) {
    for (const hint of facts.runHints) {
      if (!cmds.some((c) => c.includes(hint))) {
        cmds.push(`# Hint: ${hint}`)
      }
    }
  }

  const lines: string[] = []
  if (cmds.length > 0) {
    lines.push('```bash', cmds.join('\n\n'), '```')
  }
  if (facts.exposedPorts) {
    lines.push(`Exposed ports: ${facts.exposedPorts.map((p) => `\`${p}\``).join(', ')}`)
  }
  if (facts.entryPoint) {
    lines.push(`Detected entry point: \`${facts.entryPoint}\``)
  }

  return lines.length > 0 ? lines.join('\n\n') : 'Not detected'
}

function renderEnvironmentVariables(facts: ExtractedFacts): string {
  if (!facts.envKeys || facts.envKeys.length === 0) {
    return 'Not detected'
  }
  const rows = facts.envKeys.map((key) => `| \`${key}\` | Detected in example env file |`)
  return ['| Variable | Source |', '| --- | --- |', ...rows].join('\n')
}

function renderScripts(facts: ExtractedFacts): string {
  if (!facts.scripts || facts.scripts.length === 0) {
    return 'Not detected'
  }
  return facts.scripts
    .map((entry) => {
      const idx = entry.indexOf(':')
      if (idx === -1) return `- \`${entry}\``
      const name = entry.slice(0, idx).trim()
      const cmd = entry.slice(idx + 1).trim()
      return `- \`${name}\`: \`${cmd}\``
    })
    .join('\n')
}

function renderTesting(facts: ExtractedFacts): string {
  if (facts.testCommand) {
    return ['```bash', facts.testCommand, '```'].join('\n')
  }
  return facts.testsDetected ?? 'Not detected'
}

function renderLicense(facts: ExtractedFacts): string {
  return facts.license ?? 'Not detected'
}

export function buildFallbackReadme(snapshot: RepoSnapshot, facts: ExtractedFacts): string {
  const title = facts.name ?? snapshot.repo
  const description = facts.description ?? 'Not detected'
  const techStack = facts.stack
    ? facts.stack.map((s) => `- ${s}`).join('\n')
    : facts.primaryLanguage
      ? `- ${facts.primaryLanguage}`
      : 'Not detected'

  const structure = facts.topLevelDirs
    ? facts.topLevelDirs.map((dir) => `- \`${dir}/\``).join('\n')
    : 'Not detected'

  return [
    `# ${title}`,
    '',
    description,
    '',
    '## Features',
    '',
    'Not detected',
    '',
    '## Tech Stack',
    '',
    techStack,
    '',
    '## Prerequisites',
    '',
    renderPrerequisites(facts),
    '',
    '## Installation',
    '',
    renderInstallation(facts),
    '',
    '## Running Locally',
    '',
    renderRunningLocally(facts),
    '',
    '## Environment Variables',
    '',
    renderEnvironmentVariables(facts),
    '',
    '## Scripts',
    '',
    renderScripts(facts),
    '',
    '## Project Structure',
    '',
    structure,
    '',
    '## Testing',
    '',
    renderTesting(facts),
    '',
    '## License',
    '',
    renderLicense(facts),
    '',
  ].join('\n')
}

/**
 * Replaces a markdown H2 section body if present, or appends it at the end.
 * Used so deterministic facts (scripts, env keys, license) are never hallucinated.
 */
function upsertSection(markdown: string, heading: string, body: string): string {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp(`(^##\\s+${escaped}\\s*\\r?\\n)([\\s\\S]*?)(?=^##\\s+|(?![\\s\\S]))`, 'im')
  if (regex.test(markdown)) {
    return markdown.replace(regex, `$1\n${body.trim()}\n\n`)
  }
  return `${markdown.trimEnd()}\n\n## ${heading}\n\n${body.trim()}\n`
}

function applyDeterministicSections(markdown: string, facts: ExtractedFacts): string {
  let out = markdown
  if (facts.installCommand) {
    out = upsertSection(out, 'Installation', renderInstallation(facts))
  }
  out = upsertSection(out, 'Environment Variables', renderEnvironmentVariables(facts))
  if (facts.scripts) {
    out = upsertSection(out, 'Scripts', renderScripts(facts))
  }
  if (facts.testCommand || !facts.testsDetected) {
    out = upsertSection(out, 'Testing', renderTesting(facts))
  }
  out = upsertSection(out, 'License', renderLicense(facts))
  return `${out.trim()}\n`
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AiTimeoutError()), timeoutMs)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function generateReadme(
  ai: Env['AI'] | undefined,
  snapshot: RepoSnapshot,
  facts: ExtractedFacts,
): Promise<ReadmeGenerationResult> {
  if (!ai) {
    return {
      readme: buildFallbackReadme(snapshot, facts),
      fallback: true,
      notice: 'Workers AI binding is not available; generated deterministic README from repository facts.',
    }
  }

  try {
    const result = await runWithTimeout(
      ai.run(MODEL, {
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserPrompt(snapshot, facts) },
        ],
        max_tokens: 1500,
        temperature: 0.2,
      }),
      AI_TIMEOUT_MS,
    )

    const rawText =
      result && typeof result === 'object' && 'response' in result && typeof result.response === 'string'
        ? result.response
        : ''

    const cleaned = stripMarkdownFences(rawText)
    if (!cleaned) {
      return {
        readme: buildFallbackReadme(snapshot, facts),
        fallback: true,
        notice: 'AI returned an empty response; generated deterministic README from repository facts.',
      }
    }

    return {
      readme: applyDeterministicSections(cleaned, facts),
      fallback: false,
    }
  } catch (err) {
    const isTimeout = err instanceof AiTimeoutError
    return {
      readme: buildFallbackReadme(snapshot, facts),
      fallback: true,
      notice: isTimeout
        ? 'AI generation timed out after 25s. Showing deterministic README built from repository facts.'
        : 'Workers AI was unavailable. Showing deterministic README built from repository facts.',
    }
  }
}
