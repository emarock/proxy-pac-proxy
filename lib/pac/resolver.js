import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import createDebug from 'debug'
import { QuickJS } from 'quickjs-wasi'
import { createPacResolver } from 'pac-resolver'
import meta from '../../package.json' with { type: 'json' }
import { httpGet } from '../http/get.js'
import local from './local-address.js'

const debug = createDebug(meta.name + ':resolver')

const defaults = {
  url: undefined,
  auth: undefined
}

let cachedWasmBytes

async function loadQuickJSWasm() {
  if (!cachedWasmBytes) {
    const wasmPath = fileURLToPath(import.meta.resolve('quickjs-wasi/quickjs.wasm'))
    cachedWasmBytes = await readFile(wasmPath)
  }
  return cachedWasmBytes
}

function stripBrackets(hostname) {
  return hostname.replace(/^\[(.*)\]$/, '$1')
}

export default async function createResolver(options) {
  options = { ...defaults, ...options }

  if (typeof options.url === 'undefined') {
    throw new Error('missing url parameter')
  }

  debug('retrieving proxy.pac at %j', options.url)
  const res = await httpGet(options.url)
  if (Math.floor(res.statusCode / 100) !== 2) {
    throw new Error(res.statusMessage || `HTTP ${res.statusCode}`)
  }
  debug('proxy.pac retrieved')

  const wasm = await loadQuickJSWasm()
  const qjs = await QuickJS.create({ wasm })

  let pacFn
  try {
    pacFn = createPacResolver(qjs, res.body, {
      sandbox: {
        myIpAddress: () => local.get()
      }
    })
  } catch (err) {
    qjs.dispose()
    debug('error creating resolver for proxy.pac at %j', options.url)
    throw err
  }

  debug('returning resolver for proxy.pac at %j', options.url)

  const resolveProxy = async (uri) => {
    debug('resolving proxy for %j', uri)
    try {
      const targetUrl = new URL(uri)
      if (await local.check(stripBrackets(targetUrl.hostname))) {
        throw new Error('trying to resolve local address')
      }
      const dest = await pacFn(uri)
      const [verb, proxy] = dest.trim().split(/[\s;]+/)
      debug('proxy for %j resolved to %j', uri, proxy)
      const resolvedUrl = proxy ? new URL(`http://${proxy}`) : targetUrl
      return {
        connection: verb,
        host: stripBrackets(resolvedUrl.hostname),
        port: resolvedUrl.port
          ? Number(resolvedUrl.port)
          : (resolvedUrl.protocol === 'https:' ? 443 : 80),
        auth: proxy ? options.auth : undefined
      }
    } catch (err) {
      debug('error resolving %j: %O', uri, err)
      throw err
    }
  }

  resolveProxy.dispose = () => {
    qjs.dispose()
  }

  return resolveProxy
}
