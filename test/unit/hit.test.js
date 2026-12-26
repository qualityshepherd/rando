import { test } from 'node:test'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { shouldSkip, trackHit } from '../../worker/hit.js'

test('shouldSkip: skips static extensions', () => { assert.ok(shouldSkip('/assets/css/style.css')) })
test('shouldSkip: skips png', () => { assert.ok(shouldSkip('/apple-touch-icon.png')) })
test('shouldSkip: skips mp3', () => { assert.ok(shouldSkip('/pods/episode.mp3')) })
test('shouldSkip: skips js by extension', () => { assert.ok(shouldSkip('/src/app.js')) })
test('shouldSkip: does not skip /favicon locally (chalk classifies it centrally)', () => { assert.ok(!shouldSkip('/favicon')) })
test('shouldSkip: skips /data paths', () => { assert.ok(shouldSkip('/data/sparks.json')) })
test('shouldSkip: normal path is not skipped', () => { assert.ok(!shouldSkip('/')) })
test('shouldSkip: extension check ignores query string', () => { assert.ok(shouldSkip('/style.css?v=2')) })

// a real server standing in for chalk, keeping what it was sent
const chalk = async () => {
  const hits = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      hits.push({ secret: req.headers['x-hit-secret'], ...JSON.parse(body) })
      res.end('ok')
    })
  })
  await new Promise(resolve => server.listen(0, resolve))
  return { hits, url: `http://127.0.0.1:${server.address().port}/hit`, close: () => new Promise(resolve => server.close(resolve)) }
}

// chrome opening a page: the headers and connection chalk weighs
const browserVisit = (url) => {
  const req = new Request(url, {
    headers: { 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'Mozilla/5.0', 'sec-fetch-mode': 'navigate', 'accept-language': 'en-US,en;q=0.9', 'sec-ch-ua': '"Chromium";v="131"' }
  })
  Object.defineProperty(req, 'cf', { value: { tlsClientKeyExchangeGroup: 'X25519MLKEM768', clientTcpRtt: 22 } })
  return req
}

// sends one request through trackHit, returns what chalk got
const sendHit = async (req, env = {}, status) => {
  const chalkServer = await chalk()
  try {
    await trackHit(req, { CHALK_URL: chalkServer.url, CHALK_HIT_SECRET: 'secret', DOMAIN_NAME: 'rando.brine.dev', ...env }, status)
    return chalkServer.hits
  } finally { await chalkServer.close() }
}

const visit = (path, headers = { 'cf-connecting-ip': '1.2.3.4' }) => new Request(`https://rando.brine.dev${path}`, { headers })

test('trackHit: forwards raw signal to chalk', async () => {
  const [hit] = await sendHit(visit('/', { 'cf-connecting-ip': '1.2.3.4', 'user-agent': 'Mozilla/5.0' }))
  assert.equal(hit.secret, 'secret')
  assert.equal(hit.domain, 'rando.brine.dev')
  assert.equal(hit.path, '/')
  assert.equal(hit.ip, '1.2.3.4')
  assert.equal(hit.ua, 'Mozilla/5.0')
})

test('trackHit: forwards the response status when provided', async () => {
  const [hit] = await sendHit(visit('/nonexistent'), {}, 404)
  assert.equal(hit.status, 404)
})

test('trackHit: does not forward asset requests', async () => {
  assert.equal((await sendHit(visit('/assets/css/style.css'))).length, 0)
})

test('trackHit: does nothing without CHALK_HIT_SECRET configured', async () => {
  assert.equal((await sendHit(visit('/'), { CHALK_HIT_SECRET: undefined })).length, 0)
})

// a fork with no CHALK_URL sends nothing anywhere
test('trackHit: does nothing without CHALK_URL configured', async () => {
  assert.equal((await sendHit(visit('/'), { CHALK_URL: undefined })).length, 0)
})

test('trackHit: does nothing without a resolvable IP', async () => {
  assert.equal((await sendHit(visit('/', {}))).length, 0)
})

// what a browser sends and a script often doesn't, for chalk to weigh
test('trackHit: sends what the browser sent', async () => {
  const [hit] = await sendHit(browserVisit('https://rando.brine.dev/'))
  assert.equal(hit.signals.fetchMode, 'navigate')
  assert.equal(hit.signals.lang, 'en-US,en;q=0.9')
  assert.equal(hit.signals.clientHints, '"Chromium";v="131"')
  assert.equal(hit.signals.tlsGroup, 'X25519MLKEM768')
  assert.equal(hit.signals.rtt, 22)
})
