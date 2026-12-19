import type { RepoSnapshot } from './github.ts'

export interface ExtractedFacts {
  name: string | null
  description: string | null
  primaryLanguage: string | null
  license: string | null
  packageManager: string | null
  stack: string[] | null
  installCommand: string | null
  devCommand: string | null
  buildCommand: string | null
  startCommand: string | null
  testCommand: string | null
  scripts: string[] | null
  dependencies: string[] | null
  devDependencies: string[] | null
  engines: string[] | null
  runHints: string[] | null
  envKeys: string[] | null
  dockerInfo: string | null
  exposedPorts: string[] | null
  entryPoint: string | null
  testsDetected: string | null
  topLevelDirs: string[] | null
}

interface PackageJsonData {
  name?: unknown
  description?: unknown
  main?: unknown
  module?: unknown
  packageManager?: unknown
  scripts?: unknown
  dependencies?: unknown
  devDependencies?: unknown
  engines?: unknown
}

function nonEmptyStr(val: string | null | undefined): string | null {
  const trimmed = val?.trim()
  return trimmed ? trimmed : null
}

function nonEmptyList(items: Iterable<string>): string[] | null {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const trimmed = item.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      unique.push(trimmed)
    }
  }
  return unique.length > 0 ? unique : null
}

function findFile(files: Record<string, string>, name: string): string | null {
  if (Object.prototype.hasOwnProperty.call(files, name)) {
    return files[name]
  }
  const lower = name.toLowerCase()
  for (const [path, content] of Object.entries(files)) {
    const base = path.split('/').pop()?.toLowerCase()
    if (base === lower) return content
  }
  return null
}

function hasPath(paths: string[], target: string): boolean {
  const lower = target.toLowerCase()
  return paths.some((p) => p.toLowerCase() === lower || p.toLowerCase().endsWith(`/${lower}`))
}

function parsePackageJson(raw: string): PackageJsonData | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as PackageJsonData
    }
    return null
  } catch {
    return null
  }
}

function stringRecordKeys(obj: unknown): string[] {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return []
  return Object.keys(obj).filter((k) => k.trim().length > 0)
}

function stringRecordEntries(obj: unknown): Array<[string, string]> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return []
  const entries: Array<[string, string]> = []
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && k.trim() && v.trim()) {
      entries.push([k.trim(), v.trim()])
    }
  }
  return entries
}

function detectNodePackageManager(paths: string[], pkg: PackageJsonData | null): string {
  if (typeof pkg?.packageManager === 'string') {
    const pm = pkg.packageManager.split('@')[0]?.trim().toLowerCase()
    if (pm === 'pnpm' || pm === 'yarn' || pm === 'bun' || pm === 'npm') {
      return pm
    }
  }
  if (hasPath(paths, 'pnpm-lock.yaml')) return 'pnpm'
  if (hasPath(paths, 'yarn.lock')) return 'yarn'
  if (hasPath(paths, 'bun.lock') || hasPath(paths, 'bun.lockb')) return 'bun'
  return 'npm'
}

function formatPmRun(pm: string, script: string): string {
  if (script === 'test') {
    return pm === 'yarn' ? 'yarn test' : `${pm} test`
  }
  if (script === 'start') {
    return `${pm} start`
  }
  return pm === 'yarn' || pm === 'pnpm' ? `${pm} ${script}` : `${pm} run ${script}`
}

function parseRequirementsTxt(raw: string): string[] {
  const deps: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    const stripped = line.split('#')[0]?.trim() ?? ''
    if (!stripped || stripped.startsWith('-')) continue
    // Strip version specifiers, extras, environment markers, and URLs
    const match = stripped.match(/^([A-Za-z0-9_.-]+)/)
    if (match?.[1]) {
      deps.push(match[1])
    }
  }
  return deps
}

function extractTomlSection(raw: string, sectionHeader: string): string | null {
  const escaped = sectionHeader.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp(`^\\[${escaped}\\]\\s*$`, 'm')
  const match = regex.exec(raw)
  if (!match) return null
  const start = match.index + match[0].length
  const rest = raw.slice(start)
  const nextSection = rest.search(/^\[[^\]]+\]\s*$/m)
  return nextSection === -1 ? rest : rest.slice(0, nextSection)
}

function extractTomlStringValue(section: string, key: string): string | null {
  const regex = new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, 'm')
  const match = regex.exec(section)
  return match?.[1]?.trim() || null
}

function extractTomlDependenciesArray(section: string, key: string): string[] {
  const regex = new RegExp(`^\\s*${key}\\s*=\\s*\\[([\\s\\S]*?)\\]`, 'm')
  const match = regex.exec(section)
  if (!match?.[1]) return []
  const deps: string[] = []
  const itemRegex = /["']([^"']+)["']/g
  let itemMatch: RegExpExecArray | null
  while ((itemMatch = itemRegex.exec(match[1])) !== null) {
    const nameMatch = itemMatch[1].match(/^([A-Za-z0-9_.-]+)/)
    if (nameMatch?.[1]) deps.push(nameMatch[1])
  }
  return deps
}

function parsePyprojectToml(raw: string): {
  name: string | null
  description: string | null
  requiresPython: string | null
  deps: string[]
  devDeps: string[]
  runHints: string[]
  isPoetry: boolean
} {
  const projectSec = extractTomlSection(raw, 'project')
  const poetrySec = extractTomlSection(raw, 'tool.poetry')
  const poetryDepsSec = extractTomlSection(raw, 'tool.poetry.dependencies')
  const poetryDevSec =
    extractTomlSection(raw, 'tool.poetry.group.dev.dependencies') ??
    extractTomlSection(raw, 'tool.poetry.dev-dependencies')
  const projectScriptsSec = extractTomlSection(raw, 'project.scripts')
  const poetryScriptsSec = extractTomlSection(raw, 'tool.poetry.scripts')

  const name =
    (projectSec ? extractTomlStringValue(projectSec, 'name') : null) ??
    (poetrySec ? extractTomlStringValue(poetrySec, 'name') : null)
  const description =
    (projectSec ? extractTomlStringValue(projectSec, 'description') : null) ??
    (poetrySec ? extractTomlStringValue(poetrySec, 'description') : null)
  const requiresPython = projectSec ? extractTomlStringValue(projectSec, 'requires-python') : null

  const deps: string[] = []
  if (projectSec) {
    deps.push(...extractTomlDependenciesArray(projectSec, 'dependencies'))
  }
  if (poetryDepsSec) {
    for (const line of poetryDepsSec.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=/)
      if (m?.[1] && m[1].toLowerCase() !== 'python') {
        deps.push(m[1])
      }
    }
  }

  const devDeps: string[] = []
  for (const secHeader of ['project.optional-dependencies', 'dependency-groups']) {
    const optSec = extractTomlSection(raw, secHeader)
    if (!optSec) continue
    for (const line of optSec.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*\[/)
      if (m?.[1]) {
        devDeps.push(...extractTomlDependenciesArray(optSec, m[1]))
      }
    }
  }
  if (poetryDevSec) {
    for (const line of poetryDevSec.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=/)
      if (m?.[1]) devDeps.push(m[1])
    }
  }

  const runHints: string[] = []
  for (const sec of [projectScriptsSec, poetryScriptsSec]) {
    if (!sec) continue
    for (const line of sec.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=/)
      if (m?.[1]) runHints.push(`CLI entrypoint: ${m[1]}`)
    }
  }

  return {
    name,
    description,
    requiresPython: requiresPython ? `python ${requiresPython}` : null,
    deps,
    devDeps,
    runHints,
    isPoetry: Boolean(poetrySec || poetryDepsSec),
  }
}

function parseGoMod(raw: string): {
  moduleName: string | null
  goVersion: string | null
  deps: string[]
} {
  const moduleMatch = raw.match(/^\s*module\s+(\S+)/m)
  const goMatch = raw.match(/^\s*go\s+(\S+)/m)
  const deps: string[] = []

  const blockRegex = /require\s*\(([\s\S]*?)\)/g
  let blockMatch: RegExpExecArray | null
  while ((blockMatch = blockRegex.exec(raw)) !== null) {
    for (const line of blockMatch[1].split(/\r?\n/)) {
      const cleaned = line.split('//')[0]?.trim() ?? ''
      const m = cleaned.match(/^(\S+)\s+v\S+/)
      if (m?.[1]) deps.push(m[1])
    }
  }

  const singleRegex = /^\s*require\s+([^\s(]+)\s+v\S+/gm
  let singleMatch: RegExpExecArray | null
  while ((singleMatch = singleRegex.exec(raw)) !== null) {
    if (singleMatch[1]) deps.push(singleMatch[1])
  }

  return {
    moduleName: moduleMatch?.[1] ?? null,
    goVersion: goMatch?.[1] ? `go ${goMatch[1]}` : null,
    deps,
  }
}

function parseCargoToml(raw: string): {
  name: string | null
  description: string | null
  rustVersion: string | null
  deps: string[]
  devDeps: string[]
  hasBin: boolean
} {
  const pkgSec = extractTomlSection(raw, 'package')
  const depsSec = extractTomlSection(raw, 'dependencies')
  const devDepsSec = extractTomlSection(raw, 'dev-dependencies')

  const name = pkgSec ? extractTomlStringValue(pkgSec, 'name') : null
  const description = pkgSec ? extractTomlStringValue(pkgSec, 'description') : null
  const edition = pkgSec ? extractTomlStringValue(pkgSec, 'edition') : null
  const msrv = pkgSec ? extractTomlStringValue(pkgSec, 'rust-version') : null

  const extractTableKeys = (sec: string | null): string[] => {
    if (!sec) return []
    const keys: string[] = []
    for (const line of sec.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_-]+)\s*=/)
      if (m?.[1]) keys.push(m[1])
    }
    return keys
  }

  return {
    name,
    description,
    rustVersion: msrv ? `rust ${msrv}` : edition ? `rust edition ${edition}` : null,
    deps: extractTableKeys(depsSec),
    devDeps: extractTableKeys(devDepsSec),
    hasBin: /\[\[bin\]\]/.test(raw),
  }
}

function parsePomXml(raw: string): {
  name: string | null
  javaVersion: string | null
  deps: string[]
} {
  const artifactMatch = raw.match(/<artifactId>([^<]+)<\/artifactId>/)
  const javaMatch = raw.match(/<(?:java\.version|maven\.compiler\.source|maven\.compiler\.release)>([^<]+)<\/(?:java\.version|maven\.compiler\.source|maven\.compiler\.release)>/)

  const deps: string[] = []
  const depRegex = /<dependency>[\s\S]*?<groupId>([^<]+)<\/groupId>[\s\S]*?<artifactId>([^<]+)<\/artifactId>[\s\S]*?<\/dependency>/g
  let match: RegExpExecArray | null
  while ((match = depRegex.exec(raw)) !== null) {
    if (match[1] && match[2]) {
      deps.push(`${match[1].trim()}:${match[2].trim()}`)
    }
  }

  return {
    name: artifactMatch?.[1]?.trim() ?? null,
    javaVersion: javaMatch?.[1]?.trim() ? `java ${javaMatch[1].trim()}` : null,
    deps,
  }
}

function parseEnvKeys(files: Record<string, string>): string[] | null {
  const keys: string[] = []
  for (const [path, content] of Object.entries(files)) {
    if (!/\.env\.(example|sample|template)$/i.test(path)) continue
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const withoutExport = trimmed.replace(/^export\s+/, '')
      const match = withoutExport.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=/)
      if (match?.[1]) {
        keys.push(match[1])
      }
    }
  }
  return nonEmptyList(keys)
}

function parseDocker(files: Record<string, string>, paths: string[]): {
  dockerInfo: string | null
  exposedPorts: string[] | null
  dockerCmdHint: string | null
} {
  const hasDockerfile = hasPath(paths, 'Dockerfile')
  const hasCompose =
    hasPath(paths, 'docker-compose.yml') ||
    hasPath(paths, 'docker-compose.yaml') ||
    hasPath(paths, 'compose.yml') ||
    hasPath(paths, 'compose.yaml')

  let dockerInfo: string | null = null
  if (hasDockerfile && hasCompose) {
    dockerInfo = 'Dockerfile and Docker Compose configuration present'
  } else if (hasDockerfile) {
    dockerInfo = 'Dockerfile present'
  } else if (hasCompose) {
    dockerInfo = 'Docker Compose configuration present'
  }

  const ports: string[] = []
  let dockerCmdHint: string | null = null

  const dockerfile = findFile(files, 'Dockerfile')
  if (dockerfile) {
    for (const line of dockerfile.split(/\r?\n/)) {
      const exposeMatch = line.match(/^\s*EXPOSE\s+(.+)/i)
      if (exposeMatch?.[1]) {
        for (const token of exposeMatch[1].trim().split(/\s+/)) {
          if (/^\d+(?:\/(?:tcp|udp))?$/i.test(token)) {
            ports.push(token)
          }
        }
      }
      const cmdMatch = line.match(/^\s*(?:CMD|ENTRYPOINT)\s+(.+)/i)
      if (cmdMatch?.[1]) {
        dockerCmdHint = `Docker ${cmdMatch[0].trim().split(/\s+/)[0].toUpperCase()}: ${cmdMatch[1].trim()}`
      }
    }
  }

  const compose =
    findFile(files, 'docker-compose.yml') ??
    findFile(files, 'docker-compose.yaml') ??
    findFile(files, 'compose.yml') ??
    findFile(files, 'compose.yaml')
  if (compose) {
    const portLineRegex = /^\s*-\s*["']?(\d{2,5}:\d{2,5}(?:\/(?:tcp|udp))?|\d{2,5})["']?/gm
    let match: RegExpExecArray | null
    while ((match = portLineRegex.exec(compose)) !== null) {
      if (match[1]) ports.push(match[1])
    }
  }

  return {
    dockerInfo,
    exposedPorts: nonEmptyList(ports),
    dockerCmdHint,
  }
}

function detectEntryPoint(paths: string[], pkg: PackageJsonData | null): string | null {
  if (typeof pkg?.main === 'string' && pkg.main.trim()) {
    return pkg.main.trim()
  }
  const candidates = [
    'src/index.ts',
    'src/index.js',
    'src/main.ts',
    'src/main.js',
    'src/app.ts',
    'src/app.js',
    'src/server.ts',
    'index.ts',
    'index.js',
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
  for (const candidate of candidates) {
    if (paths.includes(candidate)) return candidate
  }
  return null
}

function detectTopLevelDirs(paths: string[]): string[] | null {
  const dirs: string[] = []
  for (const p of paths) {
    const slashIdx = p.indexOf('/')
    if (slashIdx > 0) {
      dirs.push(p.slice(0, slashIdx))
    }
  }
  return nonEmptyList(dirs)
}

function detectStack(
  snapshot: RepoSnapshot,
  deps: string[],
  devDeps: string[],
  hasDockerfile: boolean,
  hasGradle: boolean,
): string[] | null {
  const stack: string[] = []
  const allDeps = new Set([...deps, ...devDeps].map((d) => d.toLowerCase()))

  if (snapshot.language) stack.push(snapshot.language)

  if (hasPath(snapshot.paths, 'package.json')) stack.push('Node.js')
  if (hasPath(snapshot.paths, 'tsconfig.json') || allDeps.has('typescript')) stack.push('TypeScript')
  if (hasPath(snapshot.paths, 'requirements.txt') || hasPath(snapshot.paths, 'pyproject.toml')) {
    stack.push('Python')
  }
  if (hasPath(snapshot.paths, 'pom.xml')) stack.push('Java (Maven)')
  if (hasGradle) stack.push('Java/Kotlin (Gradle)')
  if (hasPath(snapshot.paths, 'go.mod')) stack.push('Go')
  if (hasPath(snapshot.paths, 'Cargo.toml')) stack.push('Rust')
  if (hasDockerfile) stack.push('Docker')

  const frameworkMap: Array<[string, string]> = [
    ['hono', 'Hono'],
    ['express', 'Express'],
    ['fastify', 'Fastify'],
    ['next', 'Next.js'],
    ['react', 'React'],
    ['vue', 'Vue'],
    ['svelte', 'Svelte'],
    ['vite', 'Vite'],
    ['@cloudflare/workers-types', 'Cloudflare Workers'],
    ['cf', 'Cloudflare Workers'],
    ['wrangler', 'Cloudflare Workers'],
    ['flask', 'Flask'],
    ['fastapi', 'FastAPI'],
    ['django', 'Django'],
    ['tailwindcss', 'Tailwind CSS'],
  ]

  for (const [depKey, label] of frameworkMap) {
    if (allDeps.has(depKey)) stack.push(label)
  }

  return nonEmptyList(stack)
}

export function extractFacts(snapshot: RepoSnapshot): ExtractedFacts {
  const { files, paths } = snapshot

  const pkgRaw = findFile(files, 'package.json')
  const pkg = pkgRaw ? parsePackageJson(pkgRaw) : null

  const reqRaw = findFile(files, 'requirements.txt')
  const pyprojectRaw = findFile(files, 'pyproject.toml')
  const goModRaw = findFile(files, 'go.mod')
  const cargoRaw = findFile(files, 'Cargo.toml')
  const pomRaw = findFile(files, 'pom.xml')
  const hasGradle = hasPath(paths, 'build.gradle') || hasPath(paths, 'build.gradle.kts')

  const pyproject = pyprojectRaw ? parsePyprojectToml(pyprojectRaw) : null
  const goMod = goModRaw ? parseGoMod(goModRaw) : null
  const cargo = cargoRaw ? parseCargoToml(cargoRaw) : null
  const pom = pomRaw ? parsePomXml(pomRaw) : null

  const pkgName = typeof pkg?.name === 'string' ? pkg.name : null
  const pkgDesc = typeof pkg?.description === 'string' ? pkg.description : null

  const name = nonEmptyStr(pkgName) ?? nonEmptyStr(pyproject?.name) ?? nonEmptyStr(cargo?.name) ?? nonEmptyStr(pom?.name) ?? nonEmptyStr(snapshot.repo)
  const description =
    nonEmptyStr(snapshot.description) ??
    nonEmptyStr(pkgDesc) ??
    nonEmptyStr(pyproject?.description) ??
    nonEmptyStr(cargo?.description)

  // Package manager & commands
  let packageManager: string | null = null
  let installCommand: string | null = null
  let devCommand: string | null = null
  let buildCommand: string | null = null
  let startCommand: string | null = null
  let testCommand: string | null = null
  const runHints: string[] = []

  const scriptEntries = stringRecordEntries(pkg?.scripts)
  const scriptMap = new Map(scriptEntries)

  if (pkg) {
    packageManager = detectNodePackageManager(paths, pkg)
    installCommand = `${packageManager} install`
    if (scriptMap.has('dev')) devCommand = formatPmRun(packageManager, 'dev')
    if (scriptMap.has('build')) buildCommand = formatPmRun(packageManager, 'build')
    if (scriptMap.has('start')) startCommand = formatPmRun(packageManager, 'start')
    if (scriptMap.has('test')) testCommand = formatPmRun(packageManager, 'test')
  } else if (pyproject || reqRaw) {
    if (hasPath(paths, 'uv.lock')) {
      packageManager = 'uv'
      installCommand = 'uv sync'
    } else if (hasPath(paths, 'poetry.lock') || pyproject?.isPoetry) {
      packageManager = 'poetry'
      installCommand = 'poetry install'
    } else if (hasPath(paths, 'Pipfile')) {
      packageManager = 'pipenv'
      installCommand = 'pipenv install'
    } else {
      packageManager = 'pip'
      installCommand = reqRaw ? 'pip install -r requirements.txt' : 'pip install -e .'
    }
  } else if (pomRaw) {
    packageManager = 'maven'
    buildCommand = 'mvn package'
    if (snapshot.hasTests) testCommand = 'mvn test'
  } else if (hasGradle) {
    packageManager = 'gradle'
    const gradleCmd = hasPath(paths, 'gradlew') ? './gradlew' : 'gradle'
    buildCommand = `${gradleCmd} build`
    if (snapshot.hasTests) testCommand = `${gradleCmd} test`
  } else if (goMod) {
    packageManager = 'go'
    installCommand = 'go mod download'
    buildCommand = 'go build ./...'
    if (snapshot.hasTests) testCommand = 'go test ./...'
    if (hasPath(paths, 'main.go')) {
      startCommand = 'go run .'
      runHints.push('go run .')
    }
  } else if (cargo) {
    packageManager = 'cargo'
    buildCommand = 'cargo build'
    if (snapshot.hasTests) testCommand = 'cargo test'
    if (cargo.hasBin || hasPath(paths, 'src/main.rs')) {
      startCommand = 'cargo run'
      runHints.push('cargo run')
    }
  }

  const allDeps: string[] = [
    ...stringRecordKeys(pkg?.dependencies),
    ...(reqRaw ? parseRequirementsTxt(reqRaw) : []),
    ...(pyproject?.deps ?? []),
    ...(goMod?.deps ?? []),
    ...(cargo?.deps ?? []),
    ...(pom?.deps ?? []),
  ]

  const allDevDeps: string[] = [
    ...stringRecordKeys(pkg?.devDependencies),
    ...(pyproject?.devDeps ?? []),
    ...(cargo?.devDeps ?? []),
  ]

  if (!testCommand && snapshot.hasTests && allDeps.concat(allDevDeps).some((d) => d.toLowerCase() === 'pytest')) {
    testCommand = packageManager === 'poetry' ? 'poetry run pytest' : 'pytest'
  }

  if (pyproject?.runHints) runHints.push(...pyproject.runHints)
  if (hasPath(paths, 'manage.py')) {
    runHints.push('python manage.py runserver')
  }
  if (allDeps.some((d) => d.toLowerCase() === 'flask') && hasPath(paths, 'app.py')) {
    runHints.push('flask --app app run')
  }
  if (allDeps.some((d) => d.toLowerCase() === 'fastapi')) {
    if (hasPath(paths, 'main.py')) runHints.push('fastapi dev main.py')
    else if (hasPath(paths, 'app.py')) runHints.push('fastapi dev app.py')
  }

  const enginesList: string[] = [
    ...stringRecordEntries(pkg?.engines).map(([k, v]) => `${k} ${v}`),
    ...(pyproject?.requiresPython ? [pyproject.requiresPython] : []),
    ...(goMod?.goVersion ? [goMod.goVersion] : []),
    ...(cargo?.rustVersion ? [cargo.rustVersion] : []),
    ...(pom?.javaVersion ? [pom.javaVersion] : []),
  ]

  const docker = parseDocker(files, paths)
  if (docker.dockerCmdHint) runHints.push(docker.dockerCmdHint)

  const envKeys = parseEnvKeys(files)
  const entryPoint = detectEntryPoint(paths, pkg)
  const topLevelDirs = detectTopLevelDirs(paths)
  const stack = detectStack(snapshot, allDeps, allDevDeps, docker.dockerInfo !== null, hasGradle)

  return {
    name,
    description,
    primaryLanguage: nonEmptyStr(snapshot.language),
    license: nonEmptyStr(snapshot.license),
    packageManager,
    stack,
    installCommand,
    devCommand,
    buildCommand,
    startCommand,
    testCommand,
    scripts: nonEmptyList(scriptEntries.map(([k, v]) => `${k}: ${v}`)),
    dependencies: nonEmptyList(allDeps),
    devDependencies: nonEmptyList(allDevDeps),
    engines: nonEmptyList(enginesList),
    runHints: nonEmptyList(runHints),
    envKeys,
    dockerInfo: docker.dockerInfo,
    exposedPorts: docker.exposedPorts,
    entryPoint,
    testsDetected: snapshot.hasTests ? 'Detected in repository' : null,
    topLevelDirs,
  }
}
