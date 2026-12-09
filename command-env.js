const meta = require('./package')
const debug = require('debug')(meta.name + ':command-env')
const request = require('request')
const os = require('os')

exports.command = 'env [options]'

exports.describe = 'Display the commands to set up the environment'

exports.builder = {
  'address': {},
  'port': {},
  'reset': {},
  'shell': {}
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

exports.handler = async (argv) => {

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
      const url = `http://${argv.address}:${argv.port}/status`
      request({
	url: url,
	json: true
      }, (err, res, body) => {
	if (err) {
	  console.error('Proxy is not running')
	  console.error(err)
	  process.exit(1)
	} else if (Math.floor(res.statusCode / 100) != 2) {
	  console.error('Proxy is not running')
	  console.error(res.statusMessage)
	  process.exit(1)
	}
	const proxy = `http://${body.host}:${body.port}`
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
      })
    }
  } catch (err) {
    console.error('Proxy is not running')
    console.error(err)
  }
}
