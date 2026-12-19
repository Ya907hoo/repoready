const form = document.getElementById('repo-form')
const repoInput = document.getElementById('repo-url')
const submitBtn = document.getElementById('submit-btn')
const loadingBox = document.getElementById('loading-state')
const errorBox = document.getElementById('error-box')
const errorMessage = document.getElementById('error-message')
const noticeBox = document.getElementById('notice-box')
const noticeMessage = document.getElementById('notice-message')
const resultSection = document.getElementById('result-section')
const cachedBadge = document.getElementById('cached-badge')
const missingSummary = document.getElementById('missing-summary')
const shareBtn = document.getElementById('share-btn')
const copyBtn = document.getElementById('copy-btn')
const downloadBtn = document.getElementById('download-btn')
const tabPreview = document.getElementById('tab-preview')
const tabMarkdown = document.getElementById('tab-markdown')
const panelPreview = document.getElementById('panel-preview')
const panelMarkdown = document.getElementById('panel-markdown')
const rawMarkdownCode = document.getElementById('raw-markdown-code')
const politeAnnouncer = document.getElementById('polite-announcer')
const exampleChips = document.querySelectorAll('.example-chip')
const themeToggle = document.getElementById('theme-toggle')
const docStats = document.getElementById('doc-stats')
const recentBar = document.getElementById('recent-bar')
const recentList = document.getElementById('recent-list')

let currentMarkdown = ''
let currentRepoUrl = ''
let copyTimer = null
let shareTimer = null

const RECENT_KEY = 'repoready-recent'

if (window.DOMPurify) {
  window.DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      node.setAttribute('rel', 'noopener noreferrer')
      node.setAttribute('target', '_blank')
    }
  })
}

function setStatusError(message) {
  if (!message) {
    errorBox.hidden = true
    errorMessage.textContent = ''
    return
  }
  errorMessage.textContent = message
  errorBox.hidden = false
}

function setNotice(message) {
  if (!message) {
    noticeBox.hidden = true
    noticeMessage.textContent = ''
    return
  }
  noticeMessage.textContent = message
  noticeBox.hidden = false
}

function setLoading(isLoading) {
  loadingBox.hidden = !isLoading
  submitBtn.disabled = isLoading
  repoInput.disabled = isLoading
  for (const chip of document.querySelectorAll('.example-chip')) {
    chip.disabled = isLoading
  }
}

function renderMarkdownPreview(markdown) {
  if (window.marked && window.DOMPurify) {
    const rawHtml = window.marked.parse(markdown, { gfm: true, breaks: false })
    const cleanHtml = window.DOMPurify.sanitize(rawHtml, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form'],
      FORBID_ATTR: ['style', 'onerror', 'onload'],
    })
    panelPreview.innerHTML = cleanHtml
    return
  }
  const fallbackPre = document.createElement('pre')
  fallbackPre.className = 'raw-markdown'
  fallbackPre.textContent = markdown
  panelPreview.replaceChildren(fallbackPre)
}

function renderMissingPills(missing) {
  missingSummary.replaceChildren()
  if (!missing) {
    missingSummary.hidden = true
    return
  }
  const items = [
    ['license', 'No LICENSE file detected'],
    ['tests', 'No tests detected'],
    ['envExample', 'No .env.example detected'],
    ['readme', 'No existing README.md'],
  ]
  const active = items.filter(([key]) => Boolean(missing[key]))
  if (active.length === 0) {
    missingSummary.hidden = true
    return
  }
  for (const [, label] of active) {
    const pill = document.createElement('span')
    pill.className = 'missing-pill'
    pill.textContent = label
    missingSummary.appendChild(pill)
  }
  missingSummary.hidden = false
}

function updateDocStats(markdown) {
  if (!docStats || !markdown) {
    if (docStats) docStats.hidden = true
    return
  }
  const words = markdown.trim().split(/\s+/).filter(Boolean).length
  const lines = markdown.split(/\r?\n/).length
  const mins = Math.max(1, Math.round(words / 200))
  docStats.textContent = `${words} words · ${lines} lines · ~${mins} min read`
  docStats.hidden = false
}

function formatRepoLabel(url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean)
    if (parts.length >= 2) return `${parts[0]}/${parts[1]}`
  } catch {
    // Fallback below
  }
  return url.replace(/^https?:\/\/github\.com\//i, '')
}

function getRecentRepos() {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveRecentRepo(repoUrl) {
  const existing = getRecentRepos().filter((item) => item !== repoUrl)
  const updated = [repoUrl, ...existing].slice(0, 5)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(updated))
  } catch {
    // Ignore storage quota errors
  }
  renderRecentRepos()
}

function renderRecentRepos() {
  if (!recentBar || !recentList) return
  const repos = getRecentRepos()
  recentList.replaceChildren()
  if (repos.length === 0) {
    recentBar.hidden = true
    return
  }
  for (const url of repos) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'example-chip'
    btn.setAttribute('data-repo', url)
    btn.textContent = formatRepoLabel(url)
    btn.addEventListener('click', () => {
      repoInput.value = url
      generateForRepo(url)
    })
    recentList.appendChild(btn)
  }
  recentBar.hidden = false
}

function selectTab(activeTab) {
  const isPreview = activeTab === tabPreview
  tabPreview.setAttribute('aria-selected', String(isPreview))
  tabPreview.tabIndex = isPreview ? 0 : -1
  tabMarkdown.setAttribute('aria-selected', String(!isPreview))
  tabMarkdown.tabIndex = isPreview ? -1 : 0
  panelPreview.hidden = !isPreview
  panelMarkdown.hidden = isPreview
}

function handleTabKeydown(event) {
  const tabs = [tabPreview, tabMarkdown]
  const currentIndex = tabs.indexOf(event.currentTarget)
  if (currentIndex === -1) return

  let nextIndex = null
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    nextIndex = currentIndex === 0 ? 1 : 0
  } else if (event.key === 'Home') {
    nextIndex = 0
  } else if (event.key === 'End') {
    nextIndex = tabs.length - 1
  }

  if (nextIndex !== null) {
    event.preventDefault()
    selectTab(tabs[nextIndex])
    tabs[nextIndex].focus()
  }
}

tabPreview.addEventListener('click', () => selectTab(tabPreview))
tabMarkdown.addEventListener('click', () => selectTab(tabMarkdown))
tabPreview.addEventListener('keydown', handleTabKeydown)
tabMarkdown.addEventListener('keydown', handleTabKeydown)

async function generateForRepo(repoUrl) {
  const trimmed = repoUrl.trim()
  if (!trimmed) {
    setStatusError('Please enter a public GitHub repository URL.')
    repoInput.focus()
    return
  }

  setStatusError('')
  setNotice('')
  setLoading(true)

  try {
    const response = await fetch('/api/readme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: trimmed }),
    })

    const data = await response.json().catch(() => null)
    if (!response.ok) {
      const msg = data && typeof data.error === 'string'
        ? data.error
        : `Request failed with status ${response.status}.`
      setStatusError(msg)
      return
    }

    if (!data || typeof data.readme !== 'string') {
      setStatusError('Received an unexpected response from the server.')
      return
    }

    currentMarkdown = data.readme
    currentRepoUrl = trimmed
    const nextUrl = new URL(window.location.href)
    nextUrl.searchParams.set('repo', trimmed)
    window.history.replaceState({}, '', nextUrl)

    rawMarkdownCode.textContent = currentMarkdown
    renderMarkdownPreview(currentMarkdown)
    updateDocStats(currentMarkdown)
    saveRecentRepo(trimmed)
    cachedBadge.hidden = !data.cached
    renderMissingPills(data.missing)
    if (typeof data.notice === 'string' && data.notice) {
      setNotice(data.notice)
    }

    resultSection.hidden = false
    selectTab(tabPreview)
    politeAnnouncer.textContent = 'README generated.'
  } catch {
    setStatusError('Network error while contacting the server. Please try again.')
  } finally {
    setLoading(false)
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault()
  generateForRepo(repoInput.value)
})

for (const chip of exampleChips) {
  chip.addEventListener('click', () => {
    const repo = chip.getAttribute('data-repo') || ''
    repoInput.value = repo
    generateForRepo(repo)
  })
}

if (shareBtn) {
  shareBtn.addEventListener('click', async () => {
    if (!currentRepoUrl) return
    const shareUrl = new URL(window.location.href)
    shareUrl.searchParams.set('repo', currentRepoUrl)
    try {
      await navigator.clipboard.writeText(shareUrl.toString())
      shareBtn.textContent = 'Link copied!'
      politeAnnouncer.textContent = 'Shareable repository link copied to clipboard.'
      if (shareTimer) clearTimeout(shareTimer)
      shareTimer = setTimeout(() => {
        shareBtn.textContent = 'Share link'
      }, 1800)
    } catch {
      setStatusError('Could not copy share link. You can copy the URL from the address bar.')
    }
  })
}

copyBtn.addEventListener('click', async () => {
  if (!currentMarkdown) return
  try {
    await navigator.clipboard.writeText(currentMarkdown)
    copyBtn.textContent = 'Copied!'
    politeAnnouncer.textContent = 'README markdown copied to clipboard.'
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copyBtn.textContent = 'Copy'
    }, 1800)
  } catch {
    setStatusError('Could not access clipboard. Switch to the Markdown tab to copy manually.')
  }
})

downloadBtn.addEventListener('click', () => {
  if (!currentMarkdown) return
  const blob = new Blob([currentMarkdown], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'README.md'
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
})

/* Dark / Light Theme Toggle */
function applyTheme(theme) {
  const isLight = theme === 'light'
  document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark')
  if (themeToggle) {
    const icon = themeToggle.querySelector('.theme-icon')
    const label = themeToggle.querySelector('.theme-label')
    if (icon) icon.textContent = isLight ? '🌙' : '☀️'
    if (label) label.textContent = isLight ? 'Dark' : 'Light'
    themeToggle.setAttribute('aria-label', isLight ? 'Switch to dark theme' : 'Switch to light theme')
  }
}

const savedTheme = localStorage.getItem('repoready-theme')
applyTheme(savedTheme === 'light' ? 'light' : 'dark')
renderRecentRepos()

if (themeToggle) {
  themeToggle.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme')
    const next = current === 'light' ? 'dark' : 'light'
    applyTheme(next)
    localStorage.setItem('repoready-theme', next)
  })
}

/* Auto-load if page is opened with ?repo=... */
const initialRepo = new URLSearchParams(window.location.search).get('repo')
if (initialRepo) {
  repoInput.value = initialRepo
  generateForRepo(initialRepo)
}