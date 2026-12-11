import createDebug from 'debug'
import meta from './package.json' with { type: 'json' }
import { httpGet } from './lib/http/get.js'

const debug = createDebug(meta.name + ':command-stop')

export const command = 'stop [options]'

export const describe = 'Stop the proxy.pac proxy'

export const builder = {
  address: {
    alias: 'a',
    nargs: 1,
    string: true,
    default: '127.0.0.1',
    describe: 'The local address the proxy is bound to'
  },
  port: {
    alias: 'p',
    nargs: 1,
    number: true,
    default: 8079,
    describe: 'The local port the proxy is bound to'
  }
}

function formatHost(address) {
  return address.includes(':') && !address.startsWith('[') ? `[${address}]` : address
}

export async function handler(argv) {
  debug('handling stop command')
  try {
    const url = `http://${formatHost(argv.address)}:${argv.port}/shutdown`
    const res = await httpGet(url)
    if (Math.floor(res.statusCode / 100) !== 2) {
      console.error('Cannot stop proxy.')
      console.error(res.statusMessage)
      process.exit(1)
    }
    const cmd = process.platform === 'win32' ? meta.name : argv['$0']
    console.log('Proxy successfully stopped. ')
    console.log(
      'You may reset your shell configuration ' +
      'by running the `' + cmd + ' env -r` command.'
    )
  } catch (err) {
    console.error('Cannot stop proxy.')
    console.error(err)
    process.exit(1)
  }
}
