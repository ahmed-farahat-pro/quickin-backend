// Downloads a calendar link a host pasted. Separate from ical.ts so the network rules
// sit in one short file: https only, public addresses only, small and quick.
import https from 'node:https'
import { lookup as dnsLookup } from 'node:dns'
import type { LookupFunction } from 'node:net'
import { IcalError, isPublicAddress, normalizeFeedUrl } from './ical-core'

const MAX_BYTES = 2_000_000
const MAX_REDIRECTS = 4

/** The check runs on the address the socket is about to use, not on an earlier
 *  lookup, so a name that resolves differently the second time gains nothing. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0)
    if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) {
      return callback(new Error('address not allowed'), '', 0)
    }
    if (options.all) return callback(null, addresses)
    callback(null, addresses[0].address, addresses[0].family)
  })
}

function request(url: string, signal: AbortSignal): Promise<{ redirect?: string; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        lookup: publicLookup,
        signal,
        agent: false,
        headers: { Accept: 'text/calendar, */*;q=0.5', 'User-Agent': 'QuickIn-Calendar-Sync/1.0' },
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.destroy()
          return resolve({ redirect: res.headers.location, body: '' })
        }
        if (status !== 200) {
          res.destroy()
          return reject(new IcalError('unreachable'))
        }
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > MAX_BYTES) {
            reject(new IcalError('too_large'))
            res.destroy()
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => resolve({ body: Buffer.concat(chunks).toString('utf8') }))
        res.on('error', reject)
        // A dropped connection can close without 'end'; that is not an empty calendar.
        res.on('close', () => reject(new IcalError('unreachable')))
      }
    )
    req.on('error', reject)
  })
}

/** One deadline covers DNS, every redirect and the body. Throws only IcalError. */
export async function fetchFeed(rawUrl: string, timeoutMs: number): Promise<string> {
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    let url = normalizeFeedUrl(rawUrl)
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const { redirect, body } = await request(url, signal)
      if (redirect === undefined) return body
      url = normalizeFeedUrl(new URL(redirect, url).toString())
    }
    throw new IcalError('unreachable')
  } catch (err) {
    if (signal.aborted) throw new IcalError('timeout')
    throw err instanceof IcalError ? err : new IcalError('unreachable')
  }
}
