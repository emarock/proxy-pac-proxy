import createDebug from 'debug'
import meta from './package.json' with { type: 'json' }
import server from './server.js'

const debug = createDebug(meta.name + ':daemon')

debug('waiting for configurations')

process.on('message', async (argv) => {
  debug('starting proxy daemon')

  try {
    const daemon = await server(argv)

    daemon.on('listening', () => {
      process.send(null, () => {
        if (process.connected) {
          process.disconnect()
        }
      })
    })

    daemon.on('error', (err) => {
      debug('server error: %O', err)
      if (process.connected) {
        process.send({ message: err.message, code: err.code }, () => process.exit(1))
      } else {
        process.exit(1)
      }
    })
  } catch (err) {
    debug('server error: %O', err)
    if (process.connected) {
      process.send({ message: err.message, code: err.code }, () => process.exit(1))
    } else {
      process.exit(1)
    }
  }
})
