import createDebug from 'debug'
import meta from './package.json' with { type: 'json' }
import resolver from './lib/pac/resolver.js'
import proxy from './lib/http/proxy.js'

const debug = createDebug(meta.name + ':server')

export default async function createServer(argv) {
  debug('initializing proxy server')
  const server = proxy({
    resolve: await resolver({
      url: argv.url,
      auth: argv.username
        ? {
            username: argv.username,
            password: argv.password
          }
        : undefined
    }),
    host: argv.address,
    port: argv.port
  })

  return server
}
