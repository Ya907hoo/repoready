import type { ExtractedFacts } from './extract.ts'
import type { RepoSnapshot } from './github.ts'
import { buildUserPrompt, MODEL, SYSTEM_PROMPT } from './prompt.ts'

export { MODEL } 

const AI_TIMEOUT_MS = 25_000

const CORE_SECTIONS = [
  'Features',
  'Tech Stack',
  'Prerequisites',
  'Installation',
  'Running Locally',
  'Environment Variables',
  'Scripts',
  'Project Structure',
  'Testing',
  'License',
] as const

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

const README_PATH_REGEX = /^readme(\.(md|markdown|txt|rst))?$/i
const MANIFEST_NAMES = new Set([
  'package.json',
  'requirements.txt',
  'pyproject.toml',
  'pom.xml',
  'go.mod',
  'cargo.toml',
])
const USAGE_HEADING_ATX = /^(#{1,6})[ \t]+(?:[^\r\n]{0,24}\b)?(?:quick[ \t]*start|usage|examples?|getting[ \t]*started)\b[^\r\n]*$/im
const USAGE_HEADING_SETEXT = /^(?:[^\r\n]{0,24}\b)?(?:quick[ \t]*start|usage|examples?|getting[ \t]*started)\b[^\r\n]*\r?\n([=-]{2,})[ \t]*$/im

function hasManifest(snapshot: RepoSnapshot): boolean {
  const allPaths = [...Object.keys(snapshot.files), ...snapshot.paths]
  return allPaths.some((p) => {
    const base = p.split('/').pop()?.toLowerCase() ?? ''
    return MANIFEST_NAMES.has(base)
  })
}

function hasMeaningfulReadme(snapshot: RepoSnapshot): boolean {
  if (!snapshot.hasReadme) return false
  const entry = Object.entries(snapshot.files).find(([path]) => README_PATH_REGEX.test(path))
  if (!entry) return false
  const body = entry[1].replace(/^#[^\r\n]*$/gm, '').trim()
  return body.length >= 40
}

export function validateReadme(text: string): boolean {
  const forbiddenPhrases = [
    'ExtractedFacts',
    'existing README reference',
    'ONLY if',
    'otherwise omit',
    '(bullet list',
    '(concise',
    '(summary based',
    '(based on',
  ]

  for (const phrase of forbiddenPhrases) {
    const haystack = phrase === 'ONLY if' || phrase === 'ExtractedFacts' ? text : text.toLowerCase()
    const needle = phrase === 'ONLY if' || phrase === 'ExtractedFacts' ? phrase : phrase.toLowerCase()
    if (haystack.includes(needle)) {
      return false
    }
  }

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (/^\([^)]+\)$/.test(trimmed)) {
      const inner = trimmed.slice(1, -1).trim()
      if (inner.split(/\s+/).filter(Boolean).length >= 6) {
        return false
      }
    }
  }

  return true
}

function stripEmptyCodeBlocks(markdown: string): string {
  return markdown
    .replace(/^[ \t]*#\s*Hint:?[^\r\n]*\r?\n?/gim, '')
    .replace(/^```[^\r\n]*\r?\n[ \t\r\n]*```[ \t]*$/gm, '')
}

function stripAllFencedCodeBlocks(markdown: string): string {
  return markdown.replace(/^(```|~~~)[^\r\n]*\r?\n[\s\S]*?\r?\n\1[ \t]*$/gm, '')
}

export function extractUsageCodeBlock(snapshot: RepoSnapshot): string | null {
  const entry = Object.entries(snapshot.files).find(([path]) => README_PATH_REGEX.test(path))
  if (!entry) return null

  const content = entry[1]
  const atxMatch = USAGE_HEADING_ATX.exec(content)
  const setextMatch = USAGE_HEADING_SETEXT.exec(content)

  let startIdx = -1
  let headingLevel = 2

  if (atxMatch && (!setextMatch || atxMatch.index <= setextMatch.index)) {
    startIdx = atxMatch.index + atxMatch[0].length
    headingLevel = atxMatch[1].length
  } else if (setextMatch) {
    startIdx = setextMatch.index + setextMatch[0].length
    headingLevel = setextMatch[1].startsWith('=') ? 1 : 2
  }

  if (startIdx === -1) return null

  const afterHeading = content.slice(startIdx)
  // Bound search to the end of this section (next ATX heading of same/higher level or setext heading)
  const nextAtxRegex = new RegExp(`^#{1,${headingLevel}}[ \\t]+\\S`, 'm')
  const nextSetextRegex = /^[^\r\n]+\r?\n[=-]{2,}[ \t]*$/m
  const nextAtx = nextAtxRegex.exec(afterHeading)
  const nextSetext = nextSetextRegex.exec(afterHeading)

  let endIdx = afterHeading.length
  if (nextAtx) endIdx = Math.min(endIdx, nextAtx.index)
  if (nextSetext) endIdx = Math.min(endIdx, nextSetext.index)

  const sectionSlice = afterHeading.slice(0, endIdx)
  const fenceMatch = sectionSlice.match(/^[ \t]*(```|~~~)([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\1[ \t]*$/m)
  if (!fenceMatch) return null

  const lang = fenceMatch[2]?.trim() ?? ''
  const code = fenceMatch[3]
  if (!code.trim()) return null

  return `\`\`\`${lang}\n${code}\n\`\`\``
}

function renderPrerequisites(facts: ExtractedFacts): string | null {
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
  return items.length > 0 ? items.join('\n') : null
}

function renderInstallation(facts: ExtractedFacts): string | null {
  if (!facts.installCommand) return null
  return ['```bash', facts.installCommand, '```'].join('\n')
}

function renderRunningLocally(facts: ExtractedFacts): string | null {
  const cmds: string[] = []
  const notes: string[] = []
  if (facts.devCommand) cmds.push(`# Development\n${facts.devCommand}`)
  if (facts.startCommand && facts.startCommand !== facts.devCommand) {
    cmds.push(`# Start\n${facts.startCommand}`)
  }
  if (facts.buildCommand) cmds.push(`# Build\n${facts.buildCommand}`)
  if (facts.runHints) {
    for (const hint of facts.runHints) {
      if (hint.startsWith('CLI entrypoint:') || hint.startsWith('Docker ')) {
        notes.push(hint)
      } else if (!cmds.some((c) => c.includes(hint))) {
        cmds.push(hint)
      }
    }
  }

  const lines: string[] = []
  if (cmds.length > 0) {
    lines.push('```bash', cmds.join('\n\n'), '```')
  }
  for (const note of notes) {
    lines.push(`- ${note}`)
  }
  if (facts.exposedPorts) {
    lines.push(`Exposed ports: ${facts.exposedPorts.map((p) => `\`${p}\``).join(', ')}`)
  }
  if (facts.entryPoint) {
    lines.push(`Detected entry point: \`${facts.entryPoint}\``)
  }

  return lines.length > 0 ? lines.join('\n\n') : null
}

function renderEnvironmentVariables(facts: ExtractedFacts): string | null {
  if (!facts.envKeys || facts.envKeys.length === 0) {
    return null
  }
  const rows = facts.envKeys.map((key) => `| \`${key}\` | Detected in example env file |`)
  return ['| Variable | Source |', '| --- | --- |', ...rows].join('\n')
}

function renderScripts(facts: ExtractedFacts): string | null {
  if (!facts.scripts || facts.scripts.length === 0) {
    return null
  }
  return facts.scripts
    .map((entry) => {
      const idx = entry.indexOf(': ')
      if (idx === -1) return `- \`${entry}\``
      const name = entry.slice(0, idx).trim()
      const cmd = entry.slice(idx + 2).trim()
      return `- \`${name}\`: \`${cmd}\``
    })
    .join('\n')
}

function renderTesting(facts: ExtractedFacts): string | null {
  if (facts.testCommand) {
    return ['```bash', facts.testCommand, '```'].join('\n')
  }
  return facts.testsDetected ?? null
}

function renderLicense(facts: ExtractedFacts): string | null {
  return facts.license ?? null
}

function buildSectionRegex(headingPattern: string): RegExp {
  return new RegExp(`(^##\\s+${headingPattern}\\s*\\r?\\n)([\\s\\S]*?)(?=^##\\s+|(?![\\s\\S]))`, 'im')
}

function getSectionBody(markdown: string, heading: string): string | null {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = markdown.match(buildSectionRegex(escaped))
  return match ? match[2] : null
}

function removeSection(markdown: string, headingPattern: string): string {
  const regex = buildSectionRegex(headingPattern)
  return markdown.replace(regex, '')
}

function upsertSection(markdown: string, heading: string, body: string): string {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = buildSectionRegex(escaped)
  if (regex.test(markdown)) {
    return markdown.replace(regex, `$1\n${body.trim()}\n\n`)
  }
  return `${markdown.trimEnd()}\n\n## ${heading}\n\n${body.trim()}\n`
}

function isEffectivelyEmpty(body: string | null): boolean {
  if (!body) return true
  const cleaned = stripEmptyCodeBlocks(body)
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim()
  if (!cleaned) return true
  return /^(?:[-*]\s*)?(?:not detected|none|n\/a|unknown)\.?$/i.test(cleaned)
}

function finalizeReadme(markdown: string, snapshot: RepoSnapshot, facts: ExtractedFacts): string {
  // Strip any model-authored trailing "Not detected: ..." summary before normalizing sections.
  let out = stripEmptyCodeBlocks(markdown).replace(/\r?\n*Not detected:\s*[^\r\n]*\s*$/i, '').trim()

  const deterministicSections: Array<[string, string | null]> = [
    ['Installation', renderInstallation(facts)],
    ['Running Locally', renderRunningLocally(facts)],
    ['Environment Variables', renderEnvironmentVariables(facts)],
    ['Scripts', renderScripts(facts)],
    ['Testing', renderTesting(facts)],
    ['License', renderLicense(facts)],
  ]

  for (const [heading, content] of deterministicSections) {
    if (content) {
      out = upsertSection(out, heading, content)
    } else {
      out = removeSection(out, heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    }
  }

  // Remove any model-authored Quick Start / Usage code blocks; insert verbatim README block only if extracted.
  out = removeSection(out, 'Quick\\s*Start')
  const usageBlock = extractUsageCodeBlock(snapshot)
  if (usageBlock) {
    const existingUsage = getSectionBody(out, 'Usage')
    const cleanedProse = existingUsage ? stripAllFencedCodeBlocks(existingUsage).trim() : ''
    const usageContent =
      cleanedProse && !isEffectivelyEmpty(cleanedProse)
        ? `${cleanedProse}\n\n${usageBlock}`
        : usageBlock
    out = upsertSection(out, 'Usage', usageContent)
  } else {
    out = removeSection(out, 'Usage')
  }

  // Prune any empty or "Not detected" core sections and collect them for the single final line.
  const notDetected: string[] = []
  for (const heading of CORE_SECTIONS) {
    const body = getSectionBody(out, heading)
    if (isEffectivelyEmpty(body)) {
      if (body !== null) {
        out = removeSection(out, heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      }
      notDetected.push(heading)
    }
  }

  out = stripEmptyCodeBlocks(out).replace(/\n{3,}/g, '\n\n').trim()

  if (notDetected.length > 0) {
    out = `${out}\n\nNot detected: ${notDetected.join(', ')}`
  }

  return `${out}\n`
}

export function buildFallbackReadme(snapshot: RepoSnapshot, facts: ExtractedFacts): string {
  const title = facts.name ?? snapshot.repo
  const description = facts.description ?? 'No description was found in this repository.'
  const techStack = facts.stack
    ? facts.stack.map((s) => `- ${s}`).join('\n')
    : facts.primaryLanguage
      ? `- ${facts.primaryLanguage}`
      : null

  const structure = facts.topLevelDirs
    ? facts.topLevelDirs.map((dir) => `- \`${dir}/\``).join('\n')
    : null

  const parts: string[] = [`# ${title}`, '', description]

  const usageBlock = extractUsageCodeBlock(snapshot)
  if (usageBlock) {
    parts.push('', '## Usage', '', usageBlock)
  }

  const optionalSections: Array<[string, string | null]> = [
    ['Tech Stack', techStack],
    ['Prerequisites', renderPrerequisites(facts)],
    ['Installation', renderInstallation(facts)],
    ['Running Locally', renderRunningLocally(facts)],
    ['Environment Variables', renderEnvironmentVariables(facts)],
    ['Scripts', renderScripts(facts)],
    ['Project Structure', structure],
    ['Testing', renderTesting(facts)],
    ['License', renderLicense(facts)],
  ]

  for (const [heading, content] of optionalSections) {
    if (content) {
      parts.push('', `## ${heading}`, '', content)
    }
  }

  return finalizeReadme(parts.join('\n'), snapshot, facts)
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
  if (!hasMeaningfulReadme(snapshot) && !hasManifest(snapshot)) {
    return {
      readme: buildFallbackReadme(snapshot, facts),
      fallback: true,
      notice: 'Very little information was found in this repo, so this README is built only from what was detected.',
    }
  }

  if (!ai) {
    return {
      readme: buildFallbackReadme(snapshot, facts),
      fallback: true,
      notice: 'AI was unavailable; showing a deterministic README built from extracted repository facts.',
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
        temperature: 0.1,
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
        notice: 'AI was unavailable (empty response); showing a deterministic README built from extracted repository facts.',
      }
    }

    if (!validateReadme(cleaned)) {
      return {
        readme: buildFallbackReadme(snapshot, facts),
        fallback: true,
        notice: 'Generated output did not pass quality checks, so this README is built only from what was detected.',
      }
    }

    return {
      readme: finalizeReadme(cleaned, snapshot, facts),
      fallback: false,
    }
  } catch (err) {
    console.error('Workers AI failed:', err)
    const isTimeout = err instanceof AiTimeoutError
    return {
      readme: buildFallbackReadme(snapshot, facts),
      fallback: true,
      notice: isTimeout
        ? 'AI was unavailable (timed out after 25s); showing a deterministic README built from extracted repository facts.'
        : 'AI was unavailable; showing a deterministic README built from extracted repository facts.',
    }
  }
}
