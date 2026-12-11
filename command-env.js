import os from 'node:os'
import createDebug from 'debug'
import meta from './package.json' with { type: 'json' }
import { httpGet } from './lib/http/get.js'

const debug = createDebug(meta.name + ':command-env')

export const command = 'env [options]'

export const describe = 'Display the commands to set up the environment'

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
  },
  reset: {
    alias: 'r',
    boolean: true,
    default: false,
    describe: 'Display commands to reset the environment'
  },
  shell: {
    alias: 's',
    nargs: 1,
    string: true,
    choices: ['bash', 'cmd', 'powershell'],
    describe: 'The shell to generate commands for'
  }
}

function detectShell() {
  if (process.platform !== 'win32') {
    return 'bash'
  }
  if (process.env.SHELL || process.env.MSYSTEM) {
    return 'bash'
  }
  if (process.env.PROMPT) {
    return 'cmd'
  }
  return 'powershell'
}

function formatHost(address) {
  return address.includes(':') && !address.startsWith('[') ? `[${address}]` : address
}

export async function handler(argv) {
  debug('handling env command')
  const cmd = process.platform === 'win32' ? meta.name : argv['$0']
  const shell = argv.shell || detectShell()
  const shellArg = argv.shell ? ` -s ${argv.shell}` : ''

  try {
    if (argv.reset) {
      if (shell === 'powershell') {
        console.log('$Env:HTTP_PROXY=$null')
        console.log('$Env:HTTPS_PROXY=$null')
        console.log('$Env:NO_PROXY=$null')
        console.log('# Run this command to configure your shell:')
        console.log('# ' + cmd + ' env -r' + shellArg + ' | Out-String | Invoke-Expression')
      } else if (shell === 'cmd') {
        console.log('SET HTTP_PROXY=')
        console.log('SET HTTPS_PROXY=')
        console.log('SET NO_PROXY=')
        console.log('REM Run this command to configure your shell:')
        console.log('REM @FOR /f "tokens=*" %i IN (\'' + cmd + ' env -r' + shellArg + '\') DO @%i')
      } else {
        console.log('unset HTTP_PROXY HTTPS_PROXY NO_PROXY')
        console.log('unset http_proxy https_proxy no_proxy')
        console.log('# Run this command to configure your shell:')
        console.log('# eval $(' + cmd + ' env -r' + shellArg + ')')
      }
    } else {
      const url = `http://${formatHost(argv.address)}:${argv.port}/status`
      const res = await httpGet(url)
      if (Math.floor(res.statusCode / 100) !== 2) {
        console.error('Proxy is not running')
        console.error(res.statusMessage)
        process.exit(1)
      }
      const body = JSON.parse(res.body)
      const proxy = `http://${formatHost(body.host)}:${body.port}`
      const noproxy = `localhost,127.0.0.1,${os.hostname()},${body.host}`
      if (shell === 'powershell') {
        console.log(`$Env:HTTP_PROXY="${proxy}"`)
        console.log(`$Env:HTTPS_PROXY="${proxy}"`)
        console.log(`$Env:NO_PROXY="${noproxy}"`)
        console.log('# Run this command to configure your shell:')
        console.log('# ' + cmd + ' env' + shellArg + ' | Out-String | Invoke-Expression')
      } else if (shell === 'cmd') {
        console.log(`SET HTTP_PROXY=${proxy}`)
        console.log(`SET HTTPS_PROXY=${proxy}`)
        console.log(`SET NO_PROXY=${noproxy}`)
        console.log('REM Run this command to configure your shell:')
        console.log('REM @FOR /f "tokens=*" %i IN (\'' + cmd + ' env' + shellArg + '\') DO @%i')
      } else {
        console.log(`export HTTP_PROXY=${proxy}`)
        console.log(`export HTTPS_PROXY=${proxy}`)
        console.log(`export NO_PROXY=${noproxy}`)
        console.log(`export http_proxy=${proxy}`)
        console.log(`export https_proxy=${proxy}`)
        console.log(`export no_proxy=${noproxy}`)
        console.log('# Run this command to configure your shell:')
        console.log('# eval $(' + cmd + ' env' + shellArg + ')')
      }
    }
  } catch (err) {
    console.error('Proxy is not running')
    console.error(err)
    process.exit(1)
  }
}
