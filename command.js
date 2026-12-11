import createDebug from 'debug'
import yargs from 'yargs'
import { hideBin } from 'yargs/helpers'
import meta from './package.json' with { type: 'json' }
import * as commandStart from './command-start.js'
import * as commandStop from './command-stop.js'
import * as commandEnv from './command-env.js'

const debug = createDebug(meta.name + ':command')

export default function command() {
  debug('parsing command line')

  const cli = yargs(hideBin(process.argv))
    .scriptName(meta.name)
    .usage('Usage: $0 <command> [options]')
    .command(commandStart)
    .command(commandStop)
    .command(commandEnv)
    .command('*', false, () => {}, () => {
      cli.showHelp()
      console.error('Non-existing or no command specified.')
      process.exit(1)
    })
    .demandCommand(1)
    .help('h')
    .alias('h', 'help')
    .version('v', meta.version)
    .alias('v', 'version')
    .env(meta.name.replace(/-/g, '').toUpperCase())

  cli.parse()
}
