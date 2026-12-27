import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

// Run against a disposable, sandboxed LIMIT=2 WARM=1 server.
const base = 'http://127.0.0.1:' + (process.env.PORT || 9333)
const req = (method, path = '/sessions') => fetch(base + path, { method, headers: { 'X-Fleet': '1' } })
async function ready(count = 2) {
	for (let i = 0; i < 200; i++) {
		if ((await (await req('GET', '/health')).json()).ready === count) return
		await sleep(50)
	}
	throw Error('warm slots unavailable')
}
async function lease() {
	const r = await req('POST')
	assert.equal(r.status, 201)
	const { id, ws } = await r.json()
	const b = await chromium.connectOverCDP(ws)
	const c = b.contexts()[0]
	assert.equal(c.pages()[0].url(), 'about:blank')
	assert.equal((await c.cookies()).length, 0)
	return { id, b, c }
}
await ready()
const [a, b] = await Promise.all([lease(), lease()])
try {
	assert.equal((await req('POST')).status, 429)
	await a.c.addCookies([{ name: 'test', value: '1', url: 'http://localhost' }])
	assert.equal((await b.c.cookies()).length, 0)
	const page = b.c.pages()[0]
	await page.goto('chrome://sandbox')
	const status = await page.locator('body').innerText()
	console.log(status)
	assert.match(status, /Seccomp-BPF sandbox\s+Yes/i)
	assert.match(status, /Layer 1 Sandbox\s+Namespace/i)
	const cdp = await a.b.newBrowserCDPSession()
	await cdp.send('Browser.crash').catch(() => {})
	await ready(1)
	assert.equal(a.b.isConnected(), false)
	assert.equal(await page.evaluate(() => 6 * 7), 42)
} finally {
	await req('DELETE', '/sessions/' + a.id)
	await req('DELETE', '/sessions/' + b.id)
}
await ready()
const fresh = await lease()
assert.equal((await req('DELETE', '/sessions/' + fresh.id)).status, 204)
console.log('warm PASS')
