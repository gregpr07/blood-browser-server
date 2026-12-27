// Run sequentially, one HTTP server and one batch at a time.
import { chromium } from 'playwright-core'
import puppeteer from 'puppeteer-core'
import { launch } from 'chrome-launcher'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const port = 19477
const base = 'http://127.0.0.1:' + port
const chrome = process.env.CHROME
if (!chrome) throw Error('Set CHROME')
const args = [
	'--headless',
	'--no-first-run',
	'--no-default-browser-check',
	'--disable-background-networking',
	'--disable-component-update',
	'--disable-sync',
	'--disable-extensions',
	'--disable-dev-shm-usage',
	'--disable-gpu',
]
async function start(name) {
	if (name === 'puppeteer') {
		const b = await puppeteer.launch({
			env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME },
			executablePath: chrome,
			ignoreDefaultArgs: true,
			args: [...args, 'about:blank'],
			timeout: 10000,
		})
		return { ws: b.wsEndpoint(), stop: () => b.close() }
	}
	const b = await launch({
		chromePath: chrome,
		ignoreDefaultFlags: true,
		chromeFlags: args,
		startingUrl: 'about:blank',
		connectionPollInterval: 2,
		maxConnectionRetries: 5000,
	})
	try {
		const r = await fetch('http://127.0.0.1:' + b.port + '/json/version')
		return { ws: (await r.json()).webSocketDebuggerUrl, stop: () => b.kill() }
	} catch (e) {
		await b.kill()
		throw e
	}
}
async function server(name, n, warm) {
	if (name === 'fleet' || name === 'original') {
		const p = spawn(name === 'original' ? './fleet-base' : './fleet', {
			env: { ...process.env, PORT: port, LIMIT: n, WARM: +warm, UNSANDBOXED: 0 },
			stdio: 'inherit',
			detached: true,
		})
		await once(p, 'spawn')
		return async () => {
			const exit = once(p, 'exit')
			p.kill()
			await exit
		}
	}
	const pool = [],
		active = new Map()
	let count = 0
	async function fill() {
		if (!warm) return
		count++
		pool.push(await start(name))
	}
	const http = createServer(async (req, res) => {
		res.setHeader('Connection', 'close')
		if (req.headers['x-fleet'] !== '1' || req.headers.origin || req.headers.host !== '127.0.0.1:' + port) {
			res.writeHead(400)
			return res.end()
		}
		try {
			if (req.url === '/health') return res.end(JSON.stringify({ ready: pool.length }))
			if (req.method === 'POST') {
				if (!pool.length && count >= n) {
					res.writeHead(429)
					return res.end()
				}
				if (!pool.length) count++
				const b = pool.pop() ?? (await start(name))
				const id = randomUUID()
				active.set(id, b)
				res.writeHead(201)
				return res.end(JSON.stringify({ ws: b.ws, id }))
			}
			const id = req.url.split('/').at(-1)
			await active.get(id).stop()
			active.delete(id)
			count--
			res.writeHead(204)
			res.end()
			await fill()
		} catch (e) {
			console.error(e.name)
			res.writeHead(502)
			res.end()
		}
	})
	await Promise.all(Array.from({ length: n }, fill))
	http.listen(port, '127.0.0.1')
	await once(http, 'listening')
	return async () => {
		http.close()
		await Promise.all([...pool, ...active.values()].map((b) => b.stop()))
	}
}
function request(method, path = '/sessions') {
	return fetch(base + path, { method, headers: { 'X-Fleet': '1' }, signal: AbortSignal.timeout(15000) })
}
async function ready(target) {
	for (let k = 0; k < 1500; k++) {
		try {
			if ((await (await request('GET', '/health')).json()).ready === target) return
		} catch {}
		await sleep(10)
	}
	throw Error('readiness timeout')
}
async function sample() {
	let id, b, ms, error
	const stages = {}
	let last = performance.now()
	function mark(name) {
		const now = performance.now()
		stages[name] = now - last
		last = now
	}
	const t = performance.now()
	try {
		const r = await request('POST')
		if (r.status !== 201) throw Error('HTTP ' + r.status)
		const lease = await r.json()
		id = lease.id
		mark('lease')
		b = await chromium.connectOverCDP(lease.ws, { timeout: 10000 })
		mark('attach')
		const page = await b.contexts()[0].newPage()
		mark('page')
		await page.goto('data:text/html,<button onclick="this.textContent=42">go</button>', { timeout: 5000 })
		mark('goto')
		await page.click('button', { timeout: 5000 })
		if ((await page.textContent('button', { timeout: 1000 })) !== '42') throw Error('click')
		ms = performance.now() - t
		mark('click')
	} catch (e) {
		error = e.name
	}
	try {
		await b?.close()
		mark('disconnect')
		if (id && (await request('DELETE', '/sessions/' + id)).status !== 204) error = 'delete'
		mark('delete')
	} catch {
		error = 'cleanup'
	}
	return { ms, error, stages }
}
// Sample host idle time between blocks. Never drop a measurement once started.
function ticks() {
	const values = readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number)
	return [values[3], values.reduce((a, b) => a + b)]
}
function idle(a, b) {
	return (b[0] - a[0]) / (b[1] - a[1])
}
async function quiet() {
	for (;;) {
		const a = ticks()
		await sleep(750)
		const fraction = idle(a, ticks())
		if (fraction >= 0.5) return fraction
	}
}
const rows = []
const rounds = Number(process.argv[2] || 4)
const batches = Number(process.argv[3] || 5)
for (let round = 0; round < rounds; round++)
	for (const n of [1, 2])
		for (const warm of [true]) {
			const names = ['original', 'launcher', 'fleet', 'puppeteer']
			for (let j = 0; j < names.length; j++) {
				const name = names[([0, 1, 3, 2][j] + round) % names.length]
				const before = await quiet()
				const stop = await server(name, n, warm)
				try {
					await ready(warm ? n : 0)
					for (let k = -1; k < batches; k++) {
						const cpu = ticks()
						const t = performance.now()
						const samples = await Promise.all(Array.from({ length: n }, sample))
						if (warm) await ready(n)
						const cycle = performance.now() - t
						rows.push({
							before,
							idle: idle(cpu, ticks()),
							load: readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 4),
							round,
							n,
							warm,
							name,
							k,
							samples,
							cycle,
						})
						writeFileSync('trials.json', JSON.stringify(rows, null, 2) + '\n')
					}
					console.log(round, n, warm, name)
				} finally {
					await stop()
				}
			}
		}
