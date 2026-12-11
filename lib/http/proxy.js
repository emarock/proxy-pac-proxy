import net from 'node:net'
import http from 'node:http'
import https from 'node:https'
import createDebug from 'debug'
import meta from '../../package.json' with { type: 'json' }

const debug = createDebug(meta.name + ':proxy')

const LOOPBACK = '127.0.0.1'

const defaults = {
  address: undefined,
  resolve: undefined,
  host: LOOPBACK,
  port: 8079
}

function basicAuthHeader(auth) {
  return 'Basic ' + Buffer.from(`${auth.username}:${auth.password}`).toString('base64')
}

export default function createProxy(options) {
  options = { ...defaults, ...options }

  if (typeof options.resolve === 'undefined') {
    throw new Error('missing resolve function')
  }

  const status = {
    started: new Date(),
    status: 'alive',
    version: meta.version,
    host: ['0.0.0.0', '::'].includes(options.host) ? LOOPBACK : options.host,
    port: options.port
  }

  debug('creating server')
  const server = http.createServer()

  server.on('listening', () => {
    const addr = server.address()
    if (addr && typeof addr === 'object') {
      status.port = addr.port
    }
  })

  function rest(req, res) {
    debug('handling API call to %j', req.url)
    const match = req.url.match(/^(\/[^?#]*)/)
    const path = match ? match[1] : ''
    switch (path) {
      case '/status':
        res.setHeader('Content-Type', 'application/json')
        return res.end(JSON.stringify(status))
      case '/shutdown':
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Connection', 'close')
        res.end(JSON.stringify({
          action: 'shutdown'
        }), () => {
          server.close()
          if (typeof server.closeAllConnections === 'function') {
            server.closeAllConnections()
          }
        })
        return
      default:
        res.statusCode = 404
        res.statusMessage = 'Not Found'
        return res.end()
    }
  }

  debug('registering request handler')
  server.on('request', async (req, res) => {
    if (!/^https?:\/\//i.test(req.url)) {
      return rest(req, res)
    }
    debug('handling request to %j', req.url)
    try {
      const proxy = await options.resolve(req.url)
      const isDirect = !proxy || proxy.connection === 'DIRECT'
      const headers = { ...req.headers }

      let transport = http
      let reqOptions

      if (isDirect) {
        const target = new URL(req.url)
        transport = target.protocol === 'https:' ? https : http
        delete headers['proxy-connection']
        reqOptions = {
          host: proxy ? proxy.host : target.hostname.replace(/^\[(.*)\]$/, '$1'),
          port: proxy ? proxy.port : (target.port ? Number(target.port) : (target.protocol === 'https:' ? 443 : 80)),
          method: req.method,
          path: target.pathname + target.search,
          headers
        }
      } else {
        if (proxy.auth) {
          headers['proxy-authorization'] = basicAuthHeader(proxy.auth)
        }
        reqOptions = {
          host: proxy.host,
          port: proxy.port,
          method: req.method,
          path: req.url,
          headers
        }
      }

      const nextreq = transport.request(reqOptions, (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode, upstreamRes.statusMessage, upstreamRes.headers)
        upstreamRes.pipe(res)
      })

      nextreq.on('error', (err) => {
        debug('error: %O', err)
        if (!res.headersSent) {
          res.statusCode = 500
          res.statusMessage = String(err.message || 'Internal Server Error').replace(/[\r\n]+/g, ' ')
          res.end()
        } else {
          res.destroy(err)
        }
      })

      req.on('error', (err) => {
        debug('client request error: %O', err)
        nextreq.destroy(err)
      })

      req.pipe(nextreq)
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500
        res.statusMessage = String(err.message || 'Internal Server Error').replace(/[\r\n]+/g, ' ')
        res.end()
      } else {
        res.destroy(err)
      }
    }
  })

  debug('registering connect handler')
  server.on('connect', async (req, clisok, head) => {
    debug('handling connect to %j', req.url)
    try {
      const proxy = await options.resolve('https://' + req.url)
      debug('establishing connection to %j:%j', proxy.host, proxy.port)
      let connected = false
      const srvsok = net.connect(proxy.port, proxy.host)
      srvsok.on('connect', () => {
        connected = true
        if (proxy.connection === 'DIRECT') {
          debug('confirming connection establishment')
          clisok.write(
            'HTTP/1.1 200 Connection Established\r\n' +
            'Proxy-Agent: Node.js-Proxy\r\n' +
            '\r\n'
          )
        } else {
          srvsok.write(`CONNECT ${req.url} HTTP/${req.httpVersion}\r\n`)
          for (const [header, value] of Object.entries(req.headers)) {
            if (proxy.auth && header.toLowerCase() === 'proxy-authorization') {
              continue
            }
            srvsok.write(`${header}: ${value}\r\n`)
          }
          if (proxy.auth) {
            debug('setting proxy authorization header')
            srvsok.write(`Proxy-Authorization: ${basicAuthHeader(proxy.auth)}\r\n`)
          }
          srvsok.write('\r\n')
        }
        if (head && head.length > 0) {
          srvsok.write(head)
        }
        srvsok.pipe(clisok)
        clisok.pipe(srvsok)
      })
      srvsok.on('error', (err) => {
        debug('error on outbound server socket: %j', err)
        if (!connected && clisok.writable) {
          clisok.end(
            `HTTP/1.1 500 ${err.message}\r\n` +
            'Proxy-Connection: Keep-Alive\r\n' +
            '\r\n'
          )
        } else {
          clisok.destroy()
        }
      })
      clisok.on('error', (err) => {
        debug('error on inbound client socket: %j', err)
        debug('disconnecting outbound server socket')
        srvsok.destroy()
      })
    } catch (err) {
      if (clisok.writable) {
        clisok.end(
          `HTTP/1.1 500 ${err.message}\r\n` +
          'Proxy-Connection: Keep-Alive\r\n' +
          '\r\n'
        )
      }
    }
  })

  if (typeof options.resolve.dispose === 'function') {
    server.on('close', () => {
      options.resolve.dispose()
    })
  }

  debug('starting server on port %j', options.port)
  server.listen(options.port, options.host)

  return server
}
