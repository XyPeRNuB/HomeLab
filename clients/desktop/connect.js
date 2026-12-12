// Finds a working way to the Home Lab: the home address first, then Tailscale.
// Only the server's own certificate is accepted (it is self-signed), and the
// password is sent only after the certificate checked out.
const https = require('https')
const tls = require('tls')
const net = require('net')
const crypto = require('crypto')

const fingerprintOfPem = (pem) => (pem ? new crypto.X509Certificate(pem).fingerprint256 : null)
const fingerprintOfDer = (der) => new crypto.X509Certificate(der).fingerprint256
const derToPem = (der) => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`

// What the server shows us, without logging in (used when the certificate changed).
function peekCertificate(host, port, timeout = 4000) {
  return new Promise((resolve) => {
    const s = tls.connect({ host, port, rejectUnauthorized: false, servername: net.isIP(host) ? undefined : host, timeout }, () => {
      const c = s.getPeerCertificate(false)
      s.destroy()
      resolve(c && c.raw ? { pem: derToPem(c.raw), fingerprint: fingerprintOfDer(c.raw) } : null)
    })
    s.on('error', () => resolve(null))
    s.on('timeout', () => { s.destroy(); resolve(null) })
  })
}

/** One try at base: 'ok' | 'auth' | 'cert' | 'down' (with the new certificate for 'cert'). */
function probe(base, { user, pass, pinPem, timeout }) {
  return new Promise((resolve) => {
    let u
    try { u = new URL('/api/system', base) } catch { return resolve({ result: 'down', detail: 'bad address' }) }
    if (u.protocol !== 'https:') return resolve({ result: 'down', detail: 'needs https' })
    const host = u.hostname.replace(/^\[|\]$/g, '')
    const port = Number(u.port) || 443
    const pinFp = fingerprintOfPem(pinPem)
    let done = false
    const finish = (r) => { if (!done) { done = true; resolve(r) } }
    const req = https.request({
      host, port, path: u.pathname, method: 'GET', timeout, agent: false,
      servername: net.isIP(host) ? undefined : host,
      ca: pinPem || undefined, rejectUnauthorized: true,
      // a self-signed certificate isn't made out to this address: the pin is the check
      checkServerIdentity: (_h, cert) => (pinFp && cert && cert.raw && fingerprintOfDer(cert.raw) === pinFp ? undefined : new Error('certificate pin mismatch')),
      headers: { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64'), 'User-Agent': 'HomeLabDesktop/1', Accept: 'application/json' },
    }, (res) => {
      res.resume()
      finish(res.statusCode === 200 ? { result: 'ok' } : res.statusCode === 401 ? { result: 'auth' } : { result: 'down', detail: `HTTP ${res.statusCode}` })
    })
    req.on('timeout', () => { req.destroy(new Error('timeout')) })
    req.on('error', async (e) => {
      const tlsProblem = /certificate|self[- ]signed|pin mismatch|CERT_|unable to verify/i.test(`${e.code} ${e.message}`)
      if (!tlsProblem) return finish({ result: 'down', detail: e.code || e.message })
      const seen = await peekCertificate(host, port)
      if (seen && seen.fingerprint === pinFp) return finish({ result: 'down', detail: e.message })
      finish({ result: 'cert', ...(seen || {}) })
    })
    req.end()
  })
}

/** Try both addresses at once; prefer home. */
async function connectBest({ lan, ts, user, pass, pinPem }) {
  const opts = { user, pass, pinPem }
  const home = lan ? probe(lan, { ...opts, timeout: 2500 }) : Promise.resolve({ result: 'skipped' })
  const away = ts ? probe(ts, { ...opts, timeout: 7000 }) : Promise.resolve({ result: 'skipped' })
  const h = await home
  if (h.result === 'ok') return { ok: true, route: 'home', base: lan }
  const t = await away
  if (t.result === 'ok') return { ok: true, route: 'tailscale', base: ts }
  const tried = [{ route: 'home', base: lan, result: h.result }, { route: 'tailscale', base: ts, result: t.result }]
  if (h.result === 'auth' || t.result === 'auth') return { ok: false, kind: 'auth', tried }
  const c = h.result === 'cert' ? { ...h, base: lan } : t.result === 'cert' ? { ...t, base: ts } : null
  if (c && c.fingerprint) return { ok: false, kind: 'cert', tried, fingerprint: c.fingerprint, pem: c.pem, certBase: c.base }
  return { ok: false, kind: 'down', tried }
}

module.exports = { probe, connectBest, fingerprintOfPem }
