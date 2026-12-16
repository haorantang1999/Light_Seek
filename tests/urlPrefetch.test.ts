import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  extractHtmlText,
  extractUrls,
  isSafePublicUrl,
  parseGitHubRepoUrl,
  prefetchUrlsContext,
} from '../src/services/urlPrefetch.js'

describe('urlPrefetch: URL extraction & SSRF guard', () => {
  it('extracts public URLs from mixed Chinese/English text and strips trailing punctuation', () => {
    const urls = extractUrls(
      '这是个什么项目https://github.com/haorantang1999/handcraft-llm-kernels，还有 https://example.com/docs/intro.html。'
    )
    assert.deepEqual(urls, [
      'https://github.com/haorantang1999/handcraft-llm-kernels',
      'https://example.com/docs/intro.html',
    ])
  })

  it('blocks localhost, private IPs, credentials, and non-http schemes', () => {
    assert.equal(isSafePublicUrl('https://github.com/a/b'), true)
    assert.equal(isSafePublicUrl('http://localhost:8080/secret'), false)
    assert.equal(isSafePublicUrl('http://127.0.0.1/admin'), false)
    assert.equal(isSafePublicUrl('http://192.168.1.1/'), false)
    assert.equal(isSafePublicUrl('http://10.0.0.5/'), false)
    assert.equal(isSafePublicUrl('http://172.16.0.1/'), false)
    assert.equal(isSafePublicUrl('http://169.254.169.254/latest/meta-data/'), false)
    assert.equal(isSafePublicUrl('https://user:pass@example.com/'), false)
    assert.equal(isSafePublicUrl('file:///C:/Windows/System32'), false)
  })

  it('parses GitHub repository URLs and ignores non-repo paths', () => {
    assert.deepEqual(
      parseGitHubRepoUrl('https://github.com/haorantang1999/handcraft-llm-kernels'),
      { owner: 'haorantang1999', repo: 'handcraft-llm-kernels' }
    )
    assert.deepEqual(
      parseGitHubRepoUrl('https://github.com/haorantang1999/Light_Seek/tree/light_seek-dev'),
      { owner: 'haorantang1999', repo: 'Light_Seek', branch: 'light_seek-dev' }
    )
    assert.equal(parseGitHubRepoUrl('https://github.com/settings/tokens'), null)
    assert.equal(parseGitHubRepoUrl('https://example.com/owner/repo'), null)
  })
})

describe('urlPrefetch: HTML extraction & GitHub/generic prefetch', () => {
  it('extracts title, meta description, and body text while stripping script/style/nav', () => {
    const html = `
      <html>
        <head>
          <title>Test Page &amp; Demo</title>
          <meta name="description" content="Short summary here">
          <style>.x { color: red; }</style>
        </head>
        <body>
          <nav>Home | About</nav>
          <main><h1>Hello</h1><p>Actual content &lt;ok&gt;</p></main>
          <script>alert(1)</script>
        </body>
      </html>
    `
    const parsed = extractHtmlText(html)
    assert.equal(parsed.title, 'Test Page & Demo')
    assert.match(parsed.text, /Short summary here/)
    assert.match(parsed.text, /Actual content <ok>/)
    assert.doesNotMatch(parsed.text, /alert\(1\)/)
    assert.doesNotMatch(parsed.text, /Home \| About/)
  })

  it('fetches GitHub repo metadata and README.md cleanly', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === 'https://api.github.com/repos/haorantang1999/handcraft-llm-kernels') {
        return new Response(
          JSON.stringify({
            full_name: 'haorantang1999/handcraft-llm-kernels',
            description: 'Handcraft LLM CUDA/Triton kernels from scratch',
            language: 'CUDA',
            stargazers_count: 42,
            default_branch: 'main',
            topics: ['llm', 'cuda', 'triton'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (
        url ===
        'https://raw.githubusercontent.com/haorantang1999/handcraft-llm-kernels/main/README.md'
      ) {
        return new Response('# Handcraft LLM Kernels\nRMSNorm, RoPE, FlashAttention.', {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        })
      }
      return new Response('Not Found', { status: 404 })
    }

    const ctx = await prefetchUrlsContext(
      '这是个什么项目https://github.com/haorantang1999/handcraft-llm-kernels',
      undefined,
      mockFetch
    )
    assert.match(ctx, /haorantang1999\/handcraft-llm-kernels/)
    assert.match(ctx, /CUDA/)
    assert.match(ctx, /RMSNorm, RoPE, FlashAttention/)
  })

  it('falls back silently when URL fetch fails so chat never breaks', async () => {
    const failingFetch: typeof fetch = async () => new Response('Server Error', { status: 500 })
    const ctx = await prefetchUrlsContext('看看 https://example.com/broken', undefined, failingFetch)
    assert.equal(ctx, '')
  })

  it('respects external AbortSignal and truncates oversized content safely', async () => {
    const ac = new AbortController()
    ac.abort()
    let called = false
    const spyFetch: typeof fetch = async () => {
      called = true
      return new Response('ok', { status: 200, headers: { 'Content-Type': 'text/plain' } })
    }
    const abortedCtx = await prefetchUrlsContext('https://example.com/a', ac.signal, spyFetch)
    assert.equal(abortedCtx, '')
    assert.equal(called, false)

    const hugeBody = 'A'.repeat(25000)
    const hugeFetch: typeof fetch = async () =>
      new Response(hugeBody, { status: 200, headers: { 'Content-Type': 'text/plain' } })
    const truncatedCtx = await prefetchUrlsContext('https://example.com/huge', undefined, hugeFetch)
    assert.match(truncatedCtx, /内容已截断/)
    assert.ok(truncatedCtx.length < 19000)
  })
})
