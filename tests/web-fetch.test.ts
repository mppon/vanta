import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { Agent, fetch as undiciFetch } from 'undici'
import { createWebTools, WebFetchTool } from '../packages/tool/web'
import { decodeResponseText, parseContentType } from '../packages/tool/web/utils/content'
import { extractHtml } from '../packages/tool/web/utils/html'
import { createPinnedLookup } from '../packages/tool/web/utils/http'
import { isBlockedAddress, resolveWebTarget, type WebLookup } from '../packages/tool/web/utils/url-safety'

const PUBLIC_ADDRESS = { address: '93.184.216.34', family: 4 }

const publicLookup: WebLookup = async (hostname) => {
  if (hostname === 'private.test') return [{ address: '10.0.0.5', family: 4 }]
  if (hostname === 'mixed.test') {
    return [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }]
  }
  return [PUBLIC_ADDRESS]
}

function htmlResponse(html: string, init: ResponseInit = {}): Response {
  return new Response(html, {
    status: 200,
    ...init,
    headers: { 'content-type': 'text/html; charset=utf-8', ...(init.headers ?? {}) }
  })
}

test('url safety blocks private, local, reserved, and mapped addresses', async () => {
  assert.equal(isBlockedAddress('127.0.0.1'), true)
  assert.equal(isBlockedAddress('10.0.0.1'), true)
  assert.equal(isBlockedAddress('169.254.169.254'), true)
  assert.equal(isBlockedAddress('::1'), true)
  assert.equal(isBlockedAddress('fc00::1'), true)
  assert.equal(isBlockedAddress('fec0::1'), true)
  assert.equal(isBlockedAddress('::ffff:127.0.0.1'), true)
  assert.equal(isBlockedAddress('::ffff:7f00:1'), true)
  assert.equal(isBlockedAddress('8.8.8.8'), false)
  assert.equal(isBlockedAddress('2606:4700:4700::1111'), false)
  assert.equal(isBlockedAddress('::ffff:8.8.8.8'), false)

  await assert.rejects(resolveWebTarget('http://localhost/', publicLookup), /Blocked/)
  await assert.rejects(resolveWebTarget('http://127.0.0.1/', publicLookup), /Blocked/)
  await assert.rejects(resolveWebTarget('http://[::1]/', publicLookup), /Blocked/)
  await assert.rejects(resolveWebTarget('http://private.test/', publicLookup), /Blocked/)
  await assert.rejects(resolveWebTarget('http://mixed.test/', publicLookup), /Blocked/)
  await assert.rejects(resolveWebTarget('ftp://example.test/', publicLookup), /Unsupported URL protocol/)
  await assert.rejects(resolveWebTarget('https://user:pass@example.test/', publicLookup), /credentials/)
  await assert.rejects(resolveWebTarget('not a url', publicLookup), /Invalid URL/)

  const target = await resolveWebTarget('https://example.test/path', publicLookup)
  assert.equal(target.url.toString(), 'https://example.test/path')
  assert.deepEqual(target.addresses, [PUBLIC_ADDRESS])
})

test('pinned lookup only returns validated addresses and rejects unexpected hosts', async () => {
  const lookup = createPinnedLookup('example.test', [PUBLIC_ADDRESS])
  const addresses = await new Promise<unknown>((resolve, reject) => {
    lookup('example.test', { all: true }, (error, result) => {
      if (error) reject(error)
      else resolve(result)
    })
  })
  assert.deepEqual(addresses, [PUBLIC_ADDRESS])

  const unexpected = await new Promise<Error | null>((resolve) => {
    lookup('evil.test', {}, (error) => resolve(error))
  })
  assert.ok(unexpected instanceof Error)
  assert.match(unexpected.message, /unexpected hostname/)

  const wrongFamily = await new Promise<Error | null>((resolve) => {
    lookup('example.test', { family: 6 }, (error) => resolve(error))
  })
  assert.ok(wrongFamily instanceof Error)
  assert.match(wrongFamily.message, /No validated IPv6 address/)
})

test('undici agent connects using the pinned lookup address', async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end(`host=${request.headers.host ?? ''}`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const dispatcher = new Agent({
    connect: {
      lookup: createPinnedLookup('example.test', [{ address: '127.0.0.1', family: 4 }]),
      autoSelectFamily: false
    }
  })

  try {
    const response = await undiciFetch(`http://example.test:${port}/`, { dispatcher })
    assert.equal(response.status, 200)
    assert.equal(await response.text(), `host=example.test:${port}`)
  } finally {
    await dispatcher.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('fetches HTML and returns Markdown with untrusted content boundary', async () => {
  const calls: string[] = []
  const tool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async (input) => {
      calls.push(input)
      return htmlResponse(`<!doctype html><html><head><title>Demo Page</title></head><body><nav>ignore nav</nav><article><h1>Hello Web</h1><p>This is a <strong>test</strong> article with <a href="/docs">docs</a>.</p><pre><code>const x = 1</code></pre></article></body></html>`)
    }
  })

  const result = await tool.execute({ url: 'https://example.test/page' })
  assert.equal(result.success, true)
  assert.deepEqual(calls, ['https://example.test/page'])
  assert.match(result.content, /^URL: https:\/\/example\.test\/page\nTitle: Demo Page/)
  assert.match(result.content, /--- BEGIN UNTRUSTED WEB CONTENT ---/)
  assert.match(result.content, /--- END UNTRUSTED WEB CONTENT ---/)
  assert.match(result.content, /Hello Web/)
  assert.match(result.content, /\*\*test\*\*/)
  assert.match(result.content, /\[docs\]\(https:\/\/example\.test\/docs\)/)
  assert.equal((result.metadata as any).title, 'Demo Page')
  assert.equal((result.metadata as any).truncated, false)
  assert.match(tool.definition.description, /untrusted data/i)
})

test('supports plain text format and plain text resources', async () => {
  const htmlTool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async () => htmlResponse(`<html><head><title>Text Page</title></head><body><article><h1>Heading</h1><p>This is <strong>bold</strong> text with a <a href="/x">link</a>.</p></article></body></html>`)
  })
  const textResult = await htmlTool.execute({ url: 'https://example.test/page', format: 'text' })
  assert.match(textResult.content, /Heading/)
  assert.doesNotMatch(textResult.content, /\*\*bold\*\*/)

  const plainTool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async () => new Response('  hello\r\nworld  ', {
      status: 200,
      headers: { 'content-type': 'text/plain' }
    })
  })
  const plainResult = await plainTool.execute({ url: 'https://example.test/plain' })
  assert.match(plainResult.content, /hello\nworld/)
})

test('follows relative redirects and allows HTTPS to HTTP downgrade', async () => {
  const calls: string[] = []
  const tool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async (input) => {
      calls.push(input)
      if (input === 'https://example.test/start') {
        return new Response(null, { status: 302, headers: { location: '/final' } })
      }
      if (input === 'https://example.test/final') {
        return new Response(null, { status: 302, headers: { location: 'http://example.test/plain' } })
      }
      return new Response('final body', { status: 200, headers: { 'content-type': 'text/plain' } })
    }
  })

  const result = await tool.execute({ url: 'https://example.test/start' })
  assert.match(result.content, /URL: http:\/\/example\.test\/plain/)
  assert.match(result.content, /final body/)
  assert.deepEqual((result.metadata as any).redirects, [
    'https://example.test/final',
    'http://example.test/plain'
  ])
  assert.deepEqual(calls, [
    'https://example.test/start',
    'https://example.test/final',
    'http://example.test/plain'
  ])
})

test('blocks redirects to private addresses and limits redirect count', async () => {
  const blockedTool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async () => new Response(null, {
      status: 302,
      headers: { location: 'http://127.0.0.1/secret' }
    })
  })
  await assert.rejects(blockedTool.execute({ url: 'https://example.test/start' }), /Blocked/)

  const loopTool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async () => new Response(null, {
      status: 302,
      headers: { location: 'https://example.test/loop' }
    })
  })
  await assert.rejects(loopTool.execute({ url: 'https://example.test/loop' }), /Too many redirects/)
})

test('rejects unsupported content types, missing-type binary, and empty text', async () => {
  const pdfTool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async () => new Response('%PDF', { status: 200, headers: { 'content-type': 'application/pdf' } })
  })
  await assert.rejects(pdfTool.execute({ url: 'https://example.test/doc.pdf' }), /Unsupported Content-Type/)

  const binaryTool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async () => new Response(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x00, 0x01]), { status: 200 })
  })
  assert.equal(parseContentType(null).missing, true)
  await assert.rejects(binaryTool.execute({ url: 'https://example.test/image' }), /appears to be binary/)

  const emptyTool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async () => new Response('', { status: 200, headers: { 'content-type': 'text/plain' } })
  })
  await assert.rejects(emptyTool.execute({ url: 'https://example.test/empty' }), /No readable text content found/)
})

test('enforces response size limits and truncates output', async () => {
  const oversized = 'x'.repeat(2 * 1024 * 1024 + 1)
  const bigTool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async () => new Response(oversized, { status: 200, headers: { 'content-type': 'text/plain' } })
  })
  await assert.rejects(bigTool.execute({ url: 'https://example.test/big' }), /exceeds 2097152 bytes/)

  const tool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async () => new Response('abcdefghij', { status: 200, headers: { 'content-type': 'text/plain' } })
  })
  const result = await tool.execute({ url: 'https://example.test/short', maxChars: 5 })
  assert.match(result.content, /--- BEGIN UNTRUSTED WEB CONTENT ---\nabcde\n--- END UNTRUSTED WEB CONTENT ---/)
  assert.match(result.content, /\[Content truncated: showing 5 of 10 characters\.\]/)
  assert.equal((result.metadata as any).truncated, true)
  assert.equal((result.metadata as any).returnedChars, 5)
  assert.equal((result.metadata as any).maxChars, 5)
})

test('detects HTML meta charset and strips binary fallback noise', async () => {
  const body = Buffer.concat([
    Buffer.from('<html><head><title>Cafe</title><meta charset="windows-1252"></head><body><nav>NAVIGATION</nav><header>HEADER</header><main><p>caf'),
    Buffer.from([0xE9]),
    Buffer.from('</p></main><footer>FOOTER</footer><aside>ASIDE</aside></body></html>')
  ])
  const decoded = decodeResponseText(body, undefined, true)
  assert.match(decoded, /café/)

  const tool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async () => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } })
  })
  const result = await tool.execute({ url: 'https://example.test/cafe' })
  assert.match(result.content, /café/)
  assert.doesNotMatch(result.content, /NAVIGATION|HEADER|FOOTER|ASIDE/)

  const fallback = extractHtml(
    '<html><head><title>Small</title></head><body><nav>NAVIGATION</nav><header>HEADER</header><main><p>Small body text.</p></main><footer>FOOTER</footer><aside>ASIDE</aside></body></html>',
    'https://example.test/',
    'markdown'
  )
  assert.match(fallback.content, /Small body text\./)
  assert.doesNotMatch(fallback.content, /NAVIGATION|HEADER|FOOTER|ASIDE/)
})

test('times out slow fetches and slow DNS lookups', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const slowFetchTool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      }, { once: true })
    })
  })
  const slowFetch = slowFetchTool.execute({ url: 'https://example.test/slow' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  t.mock.timers.tick(15_000)
  await assert.rejects(slowFetch, /timed out/)

  const slowDnsTool = new WebFetchTool({
    lookup: () => new Promise(() => {}),
    fetchImpl: async () => new Response('never')
  })
  const slowDns = slowDnsTool.execute({ url: 'https://example.test/dns' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  t.mock.timers.tick(15_000)
  await assert.rejects(slowDns, /timed out/)
})

test('honors external abort signal', async () => {
  const tool = new WebFetchTool({
    lookup: publicLookup,
    fetchImpl: async () => new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } })
  })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    tool.execute({ url: 'https://example.test/page' }, { signal: controller.signal }),
    /Operation aborted/
  )
})

test('createWebTools is synchronous and returns web_fetch', () => {
  const tools = createWebTools()
  assert.equal(tools.length, 1)
  assert.equal(tools[0]?.definition.name, 'web_fetch')
})
