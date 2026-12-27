import { readFileSync } from 'node:fs'

const rows = JSON.parse(readFileSync('trials.json')).filter((r) => r.k >= 0)
const q = (xs, p = 0.5) => xs.toSorted((a, b) => a - b)[Math.ceil(p * xs.length) - 1]
const ms = (xs) => Math.round(q(xs))
console.log(
	'Median host idle before each block was ' +
		Math.round(q(rows.map((r) => r.before)) * 100) +
		'%, and during measured batches it was ' +
		Math.round(q(rows.map((r) => r.idle)) * 100) +
		'%.',
)
console.log('\n|Clients|Server|p50 ms|p95 ms|Round medians, ms|Success/s|Errors/tries|')
console.log('|---:|---|---:|---:|---|---:|---:|')
const stages = []
for (const n of [1, 2])
	for (const name of ['original', 'fleet', 'launcher', 'puppeteer']) {
		const set = rows.filter((r) => r.name === name && r.n === n)
		if (!set.length) continue
		const all = set.flatMap((r) => r.samples)
		const good = all.filter((x) => !x.error)
		const times = good.map((x) => x.ms)
		const rounds = [...new Set(set.map((r) => r.round))].map((i) =>
			ms(
				set
					.filter((r) => r.round === i)
					.flatMap((r) => r.samples)
					.filter((x) => !x.error)
					.map((x) => x.ms),
			),
		)
		const rate = (1000 * times.length) / set.reduce((a, r) => a + r.cycle, 0)
		console.log(
			`|${n}|${name}|${ms(times)}|${Math.round(q(times, 0.95))}|${rounds.join(', ')}|${rate.toFixed(2)}|${all.length - times.length}/${all.length}|`,
		)
		const values = ['lease', 'attach', 'page', 'goto', 'click', 'disconnect', 'delete'].map((k) =>
			ms(good.map((x) => x.stages[k])),
		)
		stages.push(`|${n}|${name}|${values.join('|')}|`)
	}
console.log(
	'\nMedian stage durations in milliseconds. The first five stages contribute to action latency. The final two contribute only to throughput. Medians do not add.\n',
)
console.log('|Clients|Server|Lease|Attach|Page|Navigate|Click + verify|Disconnect|Delete|')
console.log('|---:|---|---:|---:|---:|---:|---:|---:|---:|')
console.log(stages.join('\n'))
