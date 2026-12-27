import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const port = process.env.PORT || 19333
const external = process.env.EXTERNAL
const proc = external
	? null
	: spawn('./fleet', {
			env: { ...process.env, PORT: port, LIMIT: 2, TTL: 4, WARM: 0 },
			stdio: 'inherit',
			detached: true,
		})
const children = () =>
	readFileSync(`/proc/${proc.pid}/task/${proc.pid}/children`, 'utf8').trim().split(/ +/).filter(Boolean)
const profiles = new Set()
const request = (method = 'POST', path = '/sessions', headers = { 'X-Fleet': '1' }) =>
	fetch(`http://127.0.0.1:${port}${path}`, { method, headers })
async function lease() {
	const r = await request()
	assert.equal(r.status, 201)
	const { id, ws } = await r.json()
	const browser = await chromium.connectOverCDP(ws, { timeout: 5000 })
	const page = await browser.contexts()[0].newPage()
	if (proc)
		for (const pid of children()) {
			const arg = readFileSync('/proc/' + pid + '/cmdline')
				.toString()
				.split(/[ \x00]/)
				.find((a) => a.startsWith('--user-data-dir='))
			if (arg) profiles.add(arg.split('=')[1])
		}
	return { browser, page, id }
}
async function eventually(predicate) {
	for (let i = 0; i < 150; i++) {
		if (await predicate()) return
		await sleep(50)
	}
	throw Error('timeout')
}
try {
	await eventually(() =>
		request('GET', '/health').then(
			(r) => r.ok,
			() => false,
		),
	)
	assert.equal((await request('POST', '/sessions', {})).status, 400)
	assert.equal(
		(await request('POST', '/sessions', { 'X-Fleet': '1', Origin: 'https://example.org' })).status,
		400,
	)
	const [a, b] = await Promise.all([lease(), lease()])
	assert.equal((await request()).status, 429)
	const cookie = { name: 'check', value: 'A', url: 'http://localhost' }
	await a.page.context().addCookies([cookie])
	assert.equal((await a.page.context().cookies()).length, 1)
	assert.equal((await b.page.context().cookies()).length, 0)
	assert.equal((await request('DELETE', '/sessions/' + b.id)).status, 204)
	await eventually(() => !b.browser.isConnected())
	assert.equal((await request('DELETE', '/sessions/' + b.id)).status, 404)
	const c = await lease()
	assert.equal((await c.page.context().cookies()).length, 0)
	const session = await c.browser.newBrowserCDPSession()
	await session.send('Browser.crash').catch(() => {})
	await eventually(() => !c.browser.isConnected())
	assert.equal(await a.page.evaluate(() => 6 * 7), 42)
	await sleep(200)
	const d = await lease()
	assert.equal((await request('DELETE', '/sessions/' + d.id)).status, 204)
	await eventually(() => !a.browser.isConnected())
	if (proc) {
		await eventually(() => !children().length)
		assert.equal(profiles.size, 4)
		for (const dir of profiles) assert(!existsSync(dir))
		const e = await lease()
		const exit = once(proc, 'exit')
		proc.kill()
		assert.equal((await exit)[0], 0)
		await eventually(() => !e.browser.isConnected())
		for (const dir of profiles) assert(!existsSync(dir))
	}
	console.log('PASS')
} finally {
	proc?.kill()
}
