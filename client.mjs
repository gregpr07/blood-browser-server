import { chromium } from 'playwright-core'
const api = 'http://127.0.0.1:9333/sessions'
const headers = { 'X-Fleet': '1' }
const r = await fetch(api, { method: 'POST', headers })
if (!r.ok) throw Error('Lease failed with HTTP ' + r.status)
const { id, ws } = await r.json()
try {
	const browser = await chromium.connectOverCDP(ws)
	const page = await browser.contexts()[0].newPage()
	await page.goto('data:text/html,<button onclick="this.textContent=42">go</button>')
	await page.click('button')
	console.log(await page.textContent('button'))
	await browser.close()
} finally {
	await fetch(api + '/' + id, { method: 'DELETE', headers })
}
