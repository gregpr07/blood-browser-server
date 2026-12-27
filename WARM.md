# Warm request profiling

The new readiness check reduced median request-to-click time from 222 to 141 ms at one client and 307 to 230 ms at two. All 240 measured actions succeeded. Fleet beat chrome-launcher on median latency at both concurrency levels. Puppeteer recorded slightly lower medians and both adapters had higher throughput. At two clients Fleet throughput fell from 2.49 to 2.39 successful actions/s with the new check. No overall speed lead is established.

The first [baseline](BENCHMARK.md) includes cold and warm data from a busy shared host. The follow-up repeats the warm case against the original binary and both launcher adapters. Keep the two datasets separate.

## What changed

The [exploratory profile](profile.json) put the delay after the lease response. Both original and fleet in that file ran the same pre-change binary. The first three single-client samples for original had a median of 1 ms for HTTP and 101 ms for CDP attach. Chrome was still initializing after publishing DevToolsActivePort.

Warm mode now watches the initial page over a private Chrome debugging pipe. It waits for the about:blank page title and URL, then stops target discovery. Blood hands out a ready slot immediately within the same loop iteration. Chrome still runs with sandboxing, a separate process group, a new private home and a new disposable profile for every lease. Cold startup keeps its previous readiness policy. This moves renderer work before the request. It can slow replacement after a burst.

## Reproduce

Use the same [host, Chrome and dependencies](BENCHMARK.md) or record differences. Build both from the PR checkout with the same compiler. Choose a free six-CPU affinity mask on your host. The harness waits for at least 50% aggregate host idle time over 750 ms before each block. A continuously busy machine can keep it waiting. Running the harness overwrites trials.json.

```sh
npm ci
./build
d=$(mktemp -d)
git archive f8126a2 | tar -x -C "$d"
"$d/build"
mv "$d/fleet" ./fleet-base
export CHROME=/absolute/path/to/chrome
taskset -c 10-15 node trials.mjs 4 5
node spread.mjs
```

[Raw trials](trials.json) include primers, stage timings, host load and observed idle fractions. The 16-vCPU machine was shared. The idle threshold checks conditions at block start only. Other jobs can intervene and the pinned cores may have different load from the host average.

Each round uses a balanced order across four implementations. Every server appears once at each position and each ordered pair occurs once consecutively within blocks of four. For each client count and server, four rounds each include an excluded primer batch and five measured batches. One or two clients issue POST concurrently against a full pool, attach Playwright, create a page, navigate locally, click and confirm the new text. The browser is discarded after every session. Success/s includes disconnect, deletion and waiting for the replacement pool to fill. The timer excludes the quiet-window wait and first pool fill. Errors remain in the denominator. Latency quantiles use nearest rank among successful requests. The small number of rounds and correlated clients limit comparisons, especially at p95.

## Results

Median host idle before each block was 88%, and during measured batches it was 55%.

|Clients|Server|p50 ms|p95 ms|Round medians, ms|Success/s|Errors/tries|
|---:|---|---:|---:|---|---:|---:|
|1|original|222|333|312, 258, 195, 200|1.54|0/20|
|1|fleet|141|172|141, 144, 169, 131|1.59|0/20|
|1|launcher|206|236|221, 205, 211, 199|2.30|0/20|
|1|puppeteer|135|160|135, 135, 135, 137|1.92|0/20|
|2|original|307|451|305, 334, 282, 341|2.49|0/40|
|2|fleet|230|389|277, 194, 192, 235|2.39|0/40|
|2|launcher|304|367|330, 298, 276, 305|3.08|0/40|
|2|puppeteer|225|302|269, 207, 224, 193|2.64|0/40|

Median stage durations in milliseconds. The first five stages contribute to action latency. The final two contribute only to throughput. Medians do not add.

|Clients|Server|Lease|Attach|Page|Navigate|Click + verify|Disconnect|Delete|
|---:|---|---:|---:|---:|---:|---:|---:|---:|
|1|original|1|101|32|22|73|2|33|
|1|fleet|1|23|27|21|72|2|36|
|1|launcher|1|61|38|27|77|2|22|
|1|puppeteer|1|13|31|19|67|2|141|
|2|original|2|127|54|39|94|2|41|
|2|fleet|3|32|52|48|84|2|44|
|2|launcher|3|84|67|46|99|2|24|
|2|puppeteer|3|23|61|39|79|2|137|
