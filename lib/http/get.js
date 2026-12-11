import http from 'node:http'
import https from 'node:https'

const MAX_REDIRECTS = 5

export function httpGet(url, redirectsLeft = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url)
    const transport = parsed.protocol === 'https:' ? https : http

    const req = transport.get(parsed, { agent: false }, (res) => {
      const { statusCode = 0, statusMessage = '', headers } = res

      if (
        [301, 302, 303, 307, 308].includes(statusCode) &&
        headers.location &&
        redirectsLeft > 0
      ) {
        res.resume()
        const nextUrl = new URL(headers.location, parsed).href
        httpGet(nextUrl, redirectsLeft - 1).then(resolve, reject)
        return
      }

      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        resolve({
          statusCode,
          statusMessage,
          body: Buffer.concat(chunks).toString('utf8')
        })
      })
      res.on('error', reject)
    })

    req.on('error', reject)
  })
}
