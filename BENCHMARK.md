# Request to first verified click

[Raw attempts](raw.json) include the excluded primer batches. Run the following from the built checkout with Node 24 and a sandbox-capable Chrome executable. The harness overwrites raw.json. Choose six available logical CPUs if 10 to 15 are unavailable.

```sh
npm ci
export CHROME=/absolute/path/to/chrome
taskset -c 10-15 node bench.mjs 3 7
node summary.mjs
```

## Conditions

- Shared Ubuntu 24.04 x86-64 host, AMD EPYC 9554P. All clients, servers and Chrome children inherited the same six-CPU affinity. Neither frequency nor other host activity was controlled. During the first round, host load average exceeded 50 on 16 logical CPUs. Those samples remain in the table. The result describes this run only.
- Chrome for Testing 159.0.8154.6, SHA-256 `045558b2f167db04624e36d952496705418a85d87ff9b5fb55a8c40cc59201ae`. Blood 0.0.25 with Clang 19, Node v24.22.0 and Playwright Core 1.66.1.
- Fleet vs self-hosted HTTP adapters for chrome-launcher 1.2.3 and Puppeteer Core 26.3.0. Both use the real launchers with their default flags suppressed and matching headless flags. Each client gets a separate sandboxed process and disposable profile. All use localhost CDP and the same Playwright client. These are lightweight launcher baselines, no managed services or full orchestration platforms.
- Fleet reads DevToolsActivePort and sets a private HOME. Chrome-launcher polls every 2 ms then discovers the WebSocket via /json/version. Puppeteer initializes its own browser connection. Both adapters run inside the client Node process and retain the host HOME. Their shutdown methods and readiness semantics differ. A prestarted browser may still be initializing when the endpoint becomes available. This compares implementations end to end, without attributing differences to the language.
- One server at a time. Three rounds rotate server order. Each combination runs one unscored batch followed by seven measured batches with one or two simultaneous requests. Cold creates a fresh process on POST with OS caches allowed. Warm starts with one unused browser per client. A released profile is never reused. Initial pool fill is excluded.
- Each sample times HTTP POST through CDP attach, new page in the default context, local data URL navigation, click and text verification. Nearest-rank percentiles include successful samples only. Success/s divides successes by total batch wall time including client close, DELETE and warm refill to full capacity. This is a closed-loop burst workload. It does not measure sustained arrival rates or external websites.
- Exact measurement harness at [62e7b05](https://github.com/gregpr07/blood-browser-server/tree/62e7b05). Current source adds request header checks to the benchmark adapters and reformats code. The server binary was identical after formatting.

## Measurements

|Launch|Clients|Server|p50 ms|p95 ms|Success/s|Errors/tries|
|---|---:|---|---:|---:|---:|---:|
|cold|1|fleet|624|1560|1.08|0/21|
|cold|1|launcher|426|1905|1.23|0/21|
|cold|1|puppeteer|405|2946|0.68|0/21|
|cold|2|fleet|810|952|2.24|0/42|
|cold|2|launcher|665|896|2.75|0/42|
|cold|2|puppeteer|597|815|2.56|0/42|
|warm|1|fleet|263|1308|0.96|0/21|
|warm|1|launcher|204|277|2.19|0/21|
|warm|1|puppeteer|137|155|1.84|0/21|
|warm|2|fleet|340|445|2.33|0/42|
|warm|2|launcher|312|405|3.00|0/42|
|warm|2|puppeteer|230|338|2.48|0/42|

Fleet's prestarted pool reduced median action latency from 624 to 263 ms at one client and from 810 to 340 ms at two. The pool consumes resources before requests and refill still costs a browser launch. Both adapters recorded lower medians and higher warm throughput. Fleet had the lowest single-client cold p95, but that estimate rests on 21 observations under changing host load. These data do not establish an overall speed lead.
