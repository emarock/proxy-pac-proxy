import os from 'node:os'
import dns from 'node:dns/promises'
import net from 'node:net'
import createDebug from 'debug'
import meta from '../../package.json' with { type: 'json' }

const debug = createDebug(meta.name + ':local-address')

function normalizeIp(address) {
  if (!address) {
    return ''
  }
  const stripped = address.split('%')[0]
  if (net.isIPv4(stripped)) {
    return stripped
  }
  if (net.isIPv6(stripped)) {
    const mapped = stripped.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
    if (mapped && net.isIPv4(mapped[1])) {
      return mapped[1]
    }
    try {
      return new URL(`http://[${stripped}]`).hostname.slice(1, -1)
    } catch {
      return stripped.toLowerCase()
    }
  }
  return stripped.toLowerCase()
}

function isEqualIp(a, b) {
  return normalizeIp(a) === normalizeIp(b)
}

export default {
  get() {
    const ifcs = os.networkInterfaces()
    for (const ifc of Object.values(ifcs)) {
      if (!ifc) continue
      for (const addr of ifc) {
        if (!addr.internal && addr.family === 'IPv4') {
          debug('returning local address %j', addr.address)
          return addr.address
        }
      }
    }
    debug('returning local address %j', '127.0.0.1')
    return '127.0.0.1'
  },

  async check(host) {
    if (typeof host === 'undefined') {
      throw new Error('missing host parameter')
    }

    debug(`checking whether ${host} is local`)
    try {
      const { address } = await dns.lookup(host)
      const ifcs = os.networkInterfaces()
      let found = false
      for (const ifc of Object.values(ifcs)) {
        if (!ifc) continue
        for (const addr of ifc) {
          if (addr.address && isEqualIp(address, addr.address)) {
            found = true
            break
          }
        }
        if (found) break
      }
      debug(`local: ${found}`)
      return found
    } catch {
      return false
    }
  }
}
