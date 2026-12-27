# Blood Browser Server

A local Chromium session server for Linux. Our goal is to build the fastest self-hosted browser infrastructure. [Warm trials](WARM.md) compare the new readiness check with the [original baseline](BENCHMARK.md) and two launchers.

Each lease gets a new Chromium process group, private temporary home and profile, and a direct loopback CDP WebSocket. A bounded, optional warm pool moves startup ahead of requests. Every browser is discarded after one lease.

## Run locally

Use a non-root account on Linux x86-64 with a recent CPU, Clang 16+, curl and an installed sandbox-capable Chrome or Chromium executable. The build script downloads Blood 0.0.25 into a temporary directory and checks its SHA-256 if Blood isn't on PATH. No Node or Python is needed to serve.

```sh
git clone -b server https://github.com/gregpr07/blood-browser-server
cd blood-browser-server
# Ubuntu 24.04 build dependencies
sudo apt-get install clang build-essential curl ca-certificates
./build
CHROME=/absolute/path/to/chrome ./fleet
```

Use the actual binary, not a Snap wrapper. For a local smoke test use Node 24 in a second terminal in the same directory.

```sh
npm ci
node client.mjs
```

## Container quickstart

Build the native binary as above, then run the client in the same network namespace. No port publishing is required. This example is offline. The image runs as pwuser with Chrome sandboxing enabled. Our Docker default seccomp profile denied user namespace creation and Chrome reported no usable sandbox. The pinned [Playwright profile](https://github.com/microsoft/playwright/blob/08ed21cb8b9bf5257839baf867acffcb5a1e2ad4/utils/docker/seccomp_profile.json) allows clone, setns and unshare. Check your host policy before using it. If the kernel or an outer container denies user namespaces, use a host with namespace support. No privileged mode or sandbox override is required on a compatible host.

```sh
docker build -t blood-fleet .
curl -fsSL https://raw.githubusercontent.com/microsoft/playwright/08ed21cb8b9bf5257839baf867acffcb5a1e2ad4/utils/docker/seccomp_profile.json -o seccomp.json
echo 'cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849  seccomp.json' | sha256sum -c -
docker run -d --rm --name fleet-demo --network none --security-opt seccomp=seccomp.json blood-fleet
docker exec fleet-demo node --input-type=module -e '
const api = "http://127.0.0.1:9333/sessions"
const headers = {"X-Fleet":"1"}
const r = await fetch(api,{method:"POST",headers})
if (!r.ok) throw Error(String(r.status))
const {ws,id} = await r.json()
try {
  const s = new WebSocket(ws)
  s.onopen = () => s.send(JSON.stringify({id:1,method:"Browser.getVersion"}))
  await new Promise((resolve,reject) => {
    s.onmessage = e => {console.log(JSON.parse(e.data).result.product); s.close(); resolve()}
    s.onerror = reject
  })
} finally { await fetch(api+"/"+id,{method:"DELETE",headers}) }'
docker stop fleet-demo
```

## Control API

Use HTTP/1.1 at `127.0.0.1:9333` with `X-Fleet: 1`, literal numeric Host including port, no Origin and no request body. Headers are limited to 4096 bytes and one second. Each connection handles one request.

| Request | Result |
|---|---|
| POST /sessions | 201 with JSON fields `id` and `ws`, 429 at capacity, 502 on failed startup |
| DELETE /sessions/{id} | 204 after teardown, 404 for unknown or expired IDs |
| GET /health | 200 with `ready` count of unused prestarted browsers |

Use DELETE in a finally block. CDP disconnect alone leaves the lease alive until expiry. Treat both response fields as sensitive.

| Environment | Default | Meaning |
|---|---|---|
| CHROME | required | Absolute executable path |
| PORT | 9333 | Control port, 1024 to 65535 |
| LIMIT | 2 | Total slots including startups and warm spares, 1 to 16 |
| TTL | 60 | Hard lease lifetime from delivery, 1 to 3600 seconds |
| WARM | 0 | Set to 1 to prestart all slots and replace used browsers |
| UNSANDBOXED | 0 | 1 passes --no-sandbox |

## Scope and implementation

[Blood](main.blood) runs the event loop, controls admissions and HTTP outcomes, reserves pending slots, picks ready browsers, bounds startup to 10 seconds, expires leases, rotates unused spares after five minutes, and schedules crash recovery, cleanup and signal shutdown. Polling is normally 50 ms and drops to 2 ms during startup. CDP traffic goes directly to Chrome.

[Linux C FFI](linux.c) handles configuration, monotonic clock, signals, socket polling, HTTP framing and route parsing, random IDs and comparison, JSON encoding, fork/exec, DevToolsActivePort discovery, child status, process-group killing, subreaping and physical directory traversal. The child clears inherited environment variables. Blood is pre-alpha. This is a mixed Blood/C implementation under MIT.

For trusted local clients only. The custom header and Origin check discourage web requests. There is no user authentication, TLS, network isolation, resource quota per browser, or defense against another local process. Chrome has the server user's filesystem and network access. Never expose the control or CDP ports, run untrusted workloads or share a host between tenants on this basis.

Cold readiness checks the endpoint file and process status. Warm mode additionally waits for Chrome to report a page with title and URL both about:blank. The C adapter uses a private socket pair as the CDP pipe, stops target discovery after that event and keeps the pipe open until cleanup. It matches compact Chrome JSON in NUL-delimited frames of at most 4096 bytes. Incompatible Chrome builds or a missing event can cause a startup failure. Readiness is a startup signal, not a continuous health check. A hung browser can survive until TTL. Cleanup runs synchronously, so slow filesystems can delay other requests. SIGINT and SIGTERM trigger teardown. A hard server kill or host failure can leave profiles or descendants behind. Use a disposable container for stronger cleanup.

## Verify

```sh
npm ci
CHROME=/absolute/path/to/chrome node test.mjs
```

The test uses port 19333 by default and starts a separate two-slot server. It checks browser-origin rejection, parallel cookie isolation, overload, deletion, fresh replacement, a real Browser.crash, sibling survival, expiry, reaping, profile removal and SIGTERM. Set EXTERNAL=1 only for a disposable already-running test server with LIMIT=2, TTL=4 and WARM=0. External mode skips process and disk inspection and shutdown.

For the warm sandbox test, start a disposable server with WARM=1 and LIMIT=2 and run `node warm.mjs` against its port (default 9333). This checks chrome://sandbox for both namespace and seccomp-BPF sandboxing, crashes a browser, verifies refill and checks cookie isolation. With the profile downloaded above and npm ci completed, the offline version is

```sh
docker run -d --rm --name fleet-warm --network none --security-opt seccomp=seccomp.json -e WARM=1 blood-fleet
docker cp node_modules fleet-warm:/tmp/
docker cp warm.mjs fleet-warm:/tmp/
docker exec fleet-warm node /tmp/warm.mjs
docker stop fleet-warm
```
