import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WebFetchTool } from '../packages/tool/web'
import {
  applyProxyEnvToProcessEnvironment,
  getAgentEnvFilePath,
  loadProxyConfig,
  resolveProxyForUrl
} from '../packages/tool/utils/proxy-env'
import { getShellEnv } from '../packages/tool/utils/shell'

test('uses ~/.vanta/.env as the default env path', () => {
  assert.equal(getAgentEnvFilePath(), join(homedir(), '.vanta', '.env'))
})

test('loads proxy variables from .env and prefers process environment', () => {
  const directory = mkdtempSync(join(tmpdir(), 'vanta-proxy-'))
  const filePath = join(directory, '.env')
  writeFileSync(filePath, [
    'HTTP_PROXY=http://file-http.test:8080',
    'https_proxy=http://file-https.test:8443',
    'ALL_PROXY=socks5://file-all.test:1080',
    'NO_PROXY=localhost, .example.test',
    'PATH=/should/not/be-used'
  ].join('\n'))

  try {
    const config = loadProxyConfig({ https_proxy: 'http://process-https.test:9443' }, filePath)
    assert.equal(config.httpProxy, 'http://file-http.test:8080')
    assert.equal(config.httpsProxy, 'http://process-https.test:9443')
    assert.equal(config.allProxy, 'socks5://file-all.test:1080')
    assert.deepEqual(config.noProxy, ['localhost', '.example.test'])

    const environment = applyProxyEnvToProcessEnvironment({ path: '/usr/bin' }, filePath)
    assert.equal(environment.HTTP_PROXY, 'http://file-http.test:8080')
    assert.equal(environment.http_proxy, 'http://file-http.test:8080')
    assert.equal(environment.HTTPS_PROXY, 'http://file-https.test:8443')
    assert.equal(environment.ALL_PROXY, 'socks5://file-all.test:1080')
    assert.equal(environment.NO_PROXY, 'localhost, .example.test')
    assert.equal(environment.no_proxy, 'localhost, .example.test')
    assert.equal(environment.PATH, undefined)
    assert.equal(environment.path, '/usr/bin')

    const processWins = applyProxyEnvToProcessEnvironment({
      HTTP_PROXY: 'http://process-http.test:8000',
      path: '/usr/bin'
    }, filePath)
    assert.equal(processWins.HTTP_PROXY, 'http://process-http.test:8000')
    assert.equal(processWins.http_proxy, 'http://process-http.test:8000')
    assert.equal(processWins.HTTPS_PROXY, 'http://file-https.test:8443')

    const lowerCaseProcessWins = applyProxyEnvToProcessEnvironment({
      http_proxy: 'http://process-lower.test:8000',
      path: '/usr/bin'
    }, filePath)
    assert.equal(lowerCaseProcessWins.HTTP_PROXY, 'http://process-lower.test:8000')
    assert.equal(lowerCaseProcessWins.http_proxy, 'http://process-lower.test:8000')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('resolves proxy by protocol and honors NO_PROXY rules', () => {
  const config = {
    httpProxy: 'http://http-proxy.test:8080',
    httpsProxy: 'http://https-proxy.test:8443',
    allProxy: 'socks5://all-proxy.test:1080',
    noProxy: ['localhost', 'example.test', '.internal.test', 'specific.test:8080']
  }

  assert.equal(resolveProxyForUrl(new URL('http://target.test/'), config), 'http://http-proxy.test:8080')
  assert.equal(resolveProxyForUrl(new URL('https://target.test/'), config), 'http://https-proxy.test:8443')
  assert.equal(resolveProxyForUrl(new URL('http://example.test/'), config), undefined)
  assert.equal(resolveProxyForUrl(new URL('http://sub.example.test/'), config), undefined)
  assert.equal(resolveProxyForUrl(new URL('http://sub.internal.test/'), config), undefined)
  assert.equal(resolveProxyForUrl(new URL('http://specific.test:8080/'), config), undefined)
  assert.equal(resolveProxyForUrl(new URL('http://specific.test:9090/'), config), 'http://http-proxy.test:8080')
  assert.equal(resolveProxyForUrl(new URL('http://deep.wild.test/'), {
    httpProxy: 'http://http-proxy.test:8080',
    noProxy: ['*.wild.test']
  }), undefined)
  assert.equal(resolveProxyForUrl(new URL('https://target.test/'), {
    allProxy: 'socks5://all-proxy.test:1080',
    noProxy: []
  }), 'socks5://all-proxy.test:1080')
  assert.equal(resolveProxyForUrl(new URL('http://target.test/'), {
    httpProxy: 'http://http-proxy.test:8080',
    noProxy: ['*']
  }), undefined)
})

test('bash environment inherits proxy variables from .env', () => {
  const directory = mkdtempSync(join(tmpdir(), 'vanta-shell-proxy-'))
  const filePath = join(directory, '.env')
  writeFileSync(filePath, 'HTTP_PROXY=http://file-http.test:8080\nALL_PROXY=socks5://file-all.test:1080\n')

  try {
    const environment = getShellEnv({ path: '/usr/bin' }, filePath)
    assert.equal(environment.HTTP_PROXY, 'http://file-http.test:8080')
    assert.equal(environment.http_proxy, 'http://file-http.test:8080')
    assert.equal(environment.ALL_PROXY, 'socks5://file-all.test:1080')
    assert.equal(environment.all_proxy, 'socks5://file-all.test:1080')

    const processWins = getShellEnv({
      path: '/usr/bin',
      HTTP_PROXY: 'http://process-http.test:8000'
    }, filePath)
    assert.equal(processWins.HTTP_PROXY, 'http://process-http.test:8000')
    assert.equal(processWins.http_proxy, 'http://process-http.test:8000')
    assert.equal(processWins.ALL_PROXY, 'socks5://file-all.test:1080')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('web_fetch routes HTTP requests through configured proxy without local DNS', async (t) => {
  const requests: Array<{ url?: string; authorization?: string }> = []
  const server = createServer((request, response) => {
    requests.push({
      url: request.url,
      authorization: request.headers['proxy-authorization']
    })
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('proxied body')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  const { port } = server.address() as AddressInfo
  const tool = new WebFetchTool({
    proxyConfig: {
      httpProxy: `http://user:pass@127.0.0.1:${port}`,
      noProxy: []
    }
  })
  const result = await tool.execute({ url: 'http://example.test/proxied' })
  assert.equal(result.success, true)
  assert.match(result.content, /proxied body/)
  assert.deepEqual(requests, [{
    url: 'http://example.test/proxied',
    authorization: `Basic ${Buffer.from('user:pass').toString('base64')}`
  }])
})

test('web_fetch rejects unsupported proxy protocols', async () => {
  const tool = new WebFetchTool({
    proxyConfig: {
      httpProxy: 'ftp://proxy.test:21',
      noProxy: []
    }
  })
  await assert.rejects(tool.execute({ url: 'http://example.test/' }), /Unsupported proxy protocol/)
})
