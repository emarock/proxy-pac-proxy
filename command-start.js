import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import createDebug from 'debug'
import input from '@inquirer/input'
import password from '@inquirer/password'
import meta from './package.json' with { type: 'json' }
import server from './server.js'

const debug = createDebug(meta.name + ':command-start')

export const command = 'start [options]'

export const describe = 'Start the proxy.pac proxy'

export const builder = {
  url: {
    alias: 'u',
    nargs: 1,
    string: true,
    demandOption: true,
    describe: 'The proxy.pac URL'
  },
  address: {
    alias: 'a',
    nargs: 1,
    string: true,
    default: '127.0.0.1',
    describe: 'The local address the proxy will bind to'
  },
  port: {
    alias: 'p',
    nargs: 1,
    number: true,
    default: 8079,
    describe: 'The local port the proxy will bind to'
  },
  authenticate: {
    alias: 'A',
    boolean: true,
    default: false,
    describe: 'Prompt for username and password for proxy authentication'
  },
  username: {
    alias: ['user', 'U'],
    nargs: 1,
    string: true,
    describe: 'The username for proxy authentication'
  },
  password: {
    alias: ['pass', 'P'],
    nargs: 1,
    string: true,
    describe: 'The password for proxy authentication'
  },
  foreground: {
    alias: 'f',
    boolean: true,
    default: false,
    describe: 'Run in foreground'
  }
}

export async function handler(argv) {
  debug('handling start command')
  try {
    if (argv.authenticate && !argv.username) {
      argv.username = await input({
        message: 'Username:'
      })
    }

    if (argv.username && !argv.password) {
      argv.password = await password({
        message: `Password for ${argv.username}:`,
        mask: true
      })
    }

    const cmd = process.platform === 'win32' ? meta.name : argv['$0']

    if (argv.foreground) {
      const daemon = await server(argv)

      daemon.on('error', (err) => {
        console.error('Cannot start proxy.')
        console.error(err)
        process.exit(1)
      })

      daemon.on('listening', () => {
        console.log('Proxy successfully started.')
        console.log(
          'You may configure your ' +
          'shell by running the `' + cmd + ' env` command.'
        )
      })
    } else {
      const daemonPath = fileURLToPath(new URL('./daemon.js', import.meta.url))
      const daemon = fork(daemonPath, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })

      daemon.send(argv)
      daemon.on('message', (err) => {
        if (err) {
          console.error('Cannot start proxy.')
          console.error(err)
          process.exit(1)
        } else {
          console.log('Proxy successfully started.')
          console.log(
            'You may configure your ' +
            'shell by running the `' + cmd + ' env` command.'
          )
          if (daemon.connected) {
            daemon.disconnect()
          }
          daemon.unref()
          process.exit(0)
        }
      })
    }
  } catch (err) {
    console.error('Cannot start proxy.')
    console.error(err)
    process.exit(1)
  }
}
