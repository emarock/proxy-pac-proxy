import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import local from '../lib/pac/local-address.js'
import createResolver from '../lib/pac/resolver.js'
import createProxy from '../lib/http/proxy.js'

const execFileAsync = promisify(execFile)
const binPath = fileURLToPath(new URL('../bin/proxy-pac-proxy.js', import.meta.url))

function listen(server, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, () => {
      server.removeListener('error', reject)
      resolve(server.address().port)
    })
  })
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server.listening) return resolve()
    server.close(() => resolve())
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections()
    }
  })
}

describe('local-address', () => {
  it('returns an IPv4 address from get()', () => {
    const addr = local.get()
    assert.equal(net.isIPv4(addr), true)
  })

  it('detects localhost and 127.0.0.1 as local', async () => {
    assert.equal(await local.check('127.0.0.1'), true)
    assert.equal(await local.check('localhost'), true)
  })

  it('returns false for unresolvable host', async () => {
    assert.equal(await local.check('nonexistent.invalid'), false)
  })

  it('throws when host parameter is missing', async () => {
    await assert.rejects(() => local.check(), /missing host parameter/)
  })
})

describe('pac resolver', () => {
  let pacServer
  let pacPort

  before(async () => {
    pacServer = http.createServer((req, res) => {
      if (req.url === '/redirect.pac') {
        res.writeHead(302, { Location: '/proxy.pac' })
        res.end()
        return
      }
      if (req.url === '/proxy.pac') {
        res.writeHead(200, { 'Content-Type': 'application/x-ns-proxy-autoconfig' })
        res.end(`
          function FindProxyForURL(url, host) {
            if (isPlainHostName(host) || shExpMatch(host, '*.corp.invalid')) {
              return 'DIRECT';
            }
            if (host === 'direct.example') {
              return 'DIRECT';
            }
            if (host === 'myip.example') {
              var ip = myIpAddress();
              return ip && isInNet(ip, ip, '255.255.255.255') ? 'PROXY 10.0.0.1:8080' : 'DIRECT';
            }
            if (host === 'dns.example') {
              var resolved = dnsResolve('localhost');
              return resolved ? 'PROXY 10.0.0.2:8080' : 'DIRECT';
            }
            return 'PROXY proxy.corp.example:3128; DIRECT';
          }
        `)
        return
      }
      res.writeHead(404)
      res.end()
    })
    pacPort = await listen(pacServer)
  })

  after(async () => {
    await closeServer(pacServer)
  })

  it('resolves PROXY, DIRECT, myIpAddress, redirects, and concurrent calls', async () => {
    const auth = { username: 'u:1@corp', password: 'p@ss:w/rd%#&!+=?' }
    const resolve = await createResolver({
      url: `http://127.0.0.1:${pacPort}/redirect.pac`,
      auth
    })

    try {
      const [proxied, direct, viaMyIp, viaDns, viaShExp] = await Promise.all([
        resolve('http://external.example/path'),
        resolve('https://direct.example/secure'),
        resolve('http://myip.example/'),
        resolve('http://dns.example/'),
        resolve('http://printer.corp.invalid/')
      ])

      assert.deepEqual(proxied, {
        connection: 'PROXY',
        host: 'proxy.corp.example',
        port: 3128,
        auth
      })

      assert.deepEqual(direct, {
        connection: 'DIRECT',
        host: 'direct.example',
        port: 443,
        auth: undefined
      })

      assert.deepEqual(viaMyIp, {
        connection: 'PROXY',
        host: '10.0.0.1',
        port: 8080,
        auth
      })

      assert.deepEqual(viaDns, {
        connection: 'PROXY',
        host: '10.0.0.2',
        port: 8080,
        auth
      })

      assert.deepEqual(viaShExp, {
        connection: 'DIRECT',
        host: 'printer.corp.invalid',
        port: 80,
        auth: undefined
      })

      await assert.rejects(
        () => resolve('http://127.0.0.1:1234/'),
        /trying to resolve local address/
      )
    } finally {
      resolve.dispose()
    }
  })
})

describe('http proxy forwarding & credentials encoding', () => {
  const specialAuth = {
    username: 'domain\\user@corp',
    password: 'p@ss:w/rd%#&!+=? spaces'
  }
  const expectedAuthHeader =
    'Basic ' + Buffer.from(`${specialAuth.username}:${specialAuth.password}`).toString('base64')

  let upstreamProxy
  let upstreamProxyPort
  let directOrigin
  let directOriginPort
  let echoServer
  let echoPort
  let localProxy
  let localProxyPort
  const seenRequests = []
  const seenConnects = []

  before(async () => {
    // Mock upstream corporate proxy (both HTTP and CONNECT)
    upstreamProxy = http.createServer((req, res) => {
      seenRequests.push({
        url: req.url,
        method: req.method,
        proxyAuth: req.headers['proxy-authorization']
      })
      if (req.headers['proxy-authorization'] !== expectedAuthHeader) {
        res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="corp"' })
        res.end('Proxy Authentication Required')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ proxied: true, url: req.url }))
    })

    upstreamProxy.on('connect', (req, clientSocket, head) => {
      seenConnects.push({
        url: req.url,
        proxyAuth: req.headers['proxy-authorization']
      })
      if (req.headers['proxy-authorization'] !== expectedAuthHeader) {
        clientSocket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
        return
      }
      const targetSocket = net.connect(echoPort, '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head && head.length > 0) targetSocket.write(head)
        targetSocket.pipe(clientSocket)
        clientSocket.pipe(targetSocket)
      })
      targetSocket.on('error', () => clientSocket.destroy())
      clientSocket.on('error', () => targetSocket.destroy())
    })

    upstreamProxyPort = await listen(upstreamProxy)

    // Mock direct origin server
    directOrigin = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        direct: true,
        path: req.url,
        hasProxyAuth: Boolean(req.headers['proxy-authorization'])
      }))
    })
    directOriginPort = await listen(directOrigin)

    // Mock TCP echo server (for CONNECT tunnel payloads)
    echoServer = net.createServer((socket) => {
      socket.on('data', (chunk) => {
        socket.write(Buffer.concat([Buffer.from('ECHO:'), chunk]))
      })
    })
    echoPort = await listen(echoServer)

    // Local proxy under test with custom resolver
    localProxy = createProxy({
      host: '127.0.0.1',
      port: 0,
      resolve: async (uri) => {
        const parsed = new URL(uri)
        if (parsed.hostname === 'direct.test') {
          return {
            connection: 'DIRECT',
            host: '127.0.0.1',
            port: parsed.protocol === 'https:' ? echoPort : directOriginPort,
            auth: undefined
          }
        }
        return {
          connection: 'PROXY',
          host: '127.0.0.1',
          port: upstreamProxyPort,
          auth: specialAuth
        }
      }
    })
    await new Promise((resolve) => localProxy.once('listening', resolve))
    localProxyPort = localProxy.address().port
  })

  after(async () => {
    await Promise.all([
      closeServer(localProxy),
      closeServer(upstreamProxy),
      closeServer(directOrigin),
      closeServer(echoServer)
    ])
  })

  it('forwards plain HTTP requests via upstream proxy with special-char credentials', async () => {
    const res = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: localProxyPort,
        method: 'GET',
        path: 'http://external.test/hello?a=1',
        headers: { Host: 'external.test' }
      }, (res) => {
        let body = ''
        res.on('data', (c) => { body += c })
        res.on('end', () => resolve({ statusCode: res.statusCode, body }))
      })
      req.on('error', reject)
      req.end()
    })

    assert.equal(res.statusCode, 200)
    assert.deepEqual(JSON.parse(res.body), {
      proxied: true,
      url: 'http://external.test/hello?a=1'
    })
    assert.equal(seenRequests.at(-1).proxyAuth, expectedAuthHeader)
  })

  it('forwards plain HTTP DIRECT requests straight to target without proxy auth', async () => {
    const res = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: localProxyPort,
        method: 'GET',
        path: 'http://direct.test/ping?x=2',
        headers: { Host: 'direct.test' }
      }, (res) => {
        let body = ''
        res.on('data', (c) => { body += c })
        res.on('end', () => resolve({ statusCode: res.statusCode, body }))
      })
      req.on('error', reject)
      req.end()
    })

    assert.equal(res.statusCode, 200)
    assert.deepEqual(JSON.parse(res.body), {
      direct: true,
      path: '/ping?x=2',
      hasProxyAuth: false
    })
  })

  it('tunnels HTTPS CONNECT via upstream proxy with special-char credentials', async () => {
    const echoed = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: localProxyPort,
        method: 'CONNECT',
        path: 'external.test:443'
      })
      req.on('connect', (res, socket) => {
        try {
          assert.equal(res.statusCode, 200)
          socket.once('data', (chunk) => {
            socket.end()
            resolve(chunk.toString('utf8'))
          })
          socket.write('hello-proxied-tunnel')
        } catch (err) {
          socket.destroy()
          reject(err)
        }
      })
      req.on('error', reject)
      req.end()
    })

    assert.equal(echoed, 'ECHO:hello-proxied-tunnel')
    assert.equal(seenConnects.at(-1).proxyAuth, expectedAuthHeader)
  })

  it('tunnels HTTPS CONNECT DIRECT straight to target', async () => {
    const echoed = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: localProxyPort,
        method: 'CONNECT',
        path: 'direct.test:443'
      })
      req.on('connect', (res, socket) => {
        try {
          assert.equal(res.statusCode, 200)
          socket.once('data', (chunk) => {
            socket.end()
            resolve(chunk.toString('utf8'))
          })
          socket.write('hello-direct-tunnel')
        } catch (err) {
          socket.destroy()
          reject(err)
        }
      })
      req.on('error', reject)
      req.end()
    })

    assert.equal(echoed, 'ECHO:hello-direct-tunnel')
  })

  it('serves /status and 404 on unknown control endpoints', async () => {
    const statusRes = await fetch(`http://127.0.0.1:${localProxyPort}/status`)
    assert.equal(statusRes.status, 200)
    const body = await statusRes.json()
    assert.equal(body.status, 'alive')
    assert.equal(body.port, localProxyPort)

    const notFoundRes = await fetch(`http://127.0.0.1:${localProxyPort}/unknown`)
    assert.equal(notFoundRes.status, 404)
  })
})

describe('CLI end-to-end (start, env, stop)', () => {
  let pacServer
  let pacPort
  let proxyPort

  before(async () => {
    pacServer = http.createServer((req, res) => {
      res.writeHead(200)
      res.end('function FindProxyForURL(url, host) { return "DIRECT"; }')
    })
    pacPort = await listen(pacServer)

    // Pick a free port for the CLI daemon
    const probe = net.createServer()
    proxyPort = await listen(probe)
    await closeServer(probe)
  })

  after(async () => {
    await closeServer(pacServer)
  })

  it('starts daemon via PROXYPACPROXY_URL, prints shell env, and stops cleanly', async () => {
    const env = {
      ...process.env,
      PROXYPACPROXY_URL: `http://127.0.0.1:${pacPort}/proxy.pac`,
      HTTP_PROXY: 'http://127.0.0.1:1', // deliberate bogus proxy to verify control calls bypass it
      NO_PROXY: ''
    }

    const startRes = await execFileAsync(process.execPath, [
      binPath, 'start', '-a', '127.0.0.1', '-p', String(proxyPort)
    ], { env })
    assert.match(startRes.stdout, /Proxy successfully started/)

    try {
      const bashEnv = await execFileAsync(process.execPath, [
        binPath, 'env', '-a', '127.0.0.1', '-p', String(proxyPort), '-s', 'bash'
      ], { env })
      assert.match(bashEnv.stdout, new RegExp(`export HTTP_PROXY=http://127\\.0\\.0\\.1:${proxyPort}`))
      assert.match(bashEnv.stdout, new RegExp(`export https_proxy=http://127\\.0\\.0\\.1:${proxyPort}`))

      const psEnv = await execFileAsync(process.execPath, [
        binPath, 'env', '-a', '127.0.0.1', '-p', String(proxyPort), '-s', 'powershell'
      ], { env })
      assert.match(psEnv.stdout, new RegExp(`\\$Env:HTTP_PROXY="http://127\\.0\\.0\\.1:${proxyPort}"`))

      const cmdEnv = await execFileAsync(process.execPath, [
        binPath, 'env', '-a', '127.0.0.1', '-p', String(proxyPort), '-s', 'cmd'
      ], { env })
      assert.match(cmdEnv.stdout, new RegExp(`SET HTTP_PROXY=http://127\\.0\\.0\\.1:${proxyPort}`))

      const resetEnv = await execFileAsync(process.execPath, [
        binPath, 'env', '-r', '-s', 'bash'
      ], { env })
      assert.match(resetEnv.stdout, /unset HTTP_PROXY HTTPS_PROXY NO_PROXY/)
    } finally {
      const stopRes = await execFileAsync(process.execPath, [
        binPath, 'stop', '-a', '127.0.0.1', '-p', String(proxyPort)
      ], { env })
      assert.match(stopRes.stdout, /Proxy successfully stopped/)
    }
  })
})
