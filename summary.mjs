import { readFileSync } from 'node:fs'
const data = JSON.parse(readFileSync('raw.json'))
console.log('|Launch|Clients|Server|p50 ms|p95 ms|Success/s|Errors/tries|')
console.log('|---|---:|---|---:|---:|---:|---:|')
for (const warm of [false, true])
	for (const n of [1, 2])
		for (const name of ['fleet', 'launcher', 'puppeteer']) {
			const rows = data.filter((r) => r.name === name && r.warm === warm && r.n === n && r.k >= 0)
			const all = rows.flatMap((r) => r.samples)
			const times = all
				.filter((s) => !s.error)
				.map((s) => s.ms)
				.sort((a, b) => a - b)
			const q = (p) => Math.round(times[Math.ceil(p * times.length) - 1])
			const rate = (1000 * times.length) / rows.reduce((a, r) => a + r.cycle, 0)
			console.log(
				`|${warm ? 'warm' : 'cold'}|${n}|${name}|${q(0.5)}|${q(0.95)}|${rate.toFixed(2)}|${all.length - times.length}/${all.length}|`,
			)
		}
