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
const copyBtn = document.getElementById('copy-btn')
const downloadBtn = document.getElementById('download-btn')
const tabPreview = document.getElementById('tab-preview')
const tabMarkdown = document.getElementById('tab-markdown')
const panelPreview = document.getElementById('panel-preview')
const panelMarkdown = document.getElementById('panel-markdown')
const rawMarkdownCode = document.getElementById('raw-markdown-code')
const politeAnnouncer = document.getElementById('polite-announcer')
const exampleChips = document.querySelectorAll('.example-chip')

let currentMarkdown = ''
let copyTimer = null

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
  for (const chip of exampleChips) {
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
    rawMarkdownCode.textContent = currentMarkdown
    renderMarkdownPreview(currentMarkdown)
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
