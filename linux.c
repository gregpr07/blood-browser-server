#define _GNU_SOURCE
#define _XOPEN_SOURCE 700
#include <arpa/inet.h>
#include <fcntl.h>
#include <ftw.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/random.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define MAX 16
typedef struct {
	pid_t pid;
	int pipe, loaded;
	size_t used;
	char event[4096];
	char dir[64], id[33], ws[192];
} Browser;
static Browser browsers[MAX];
static char *chrome, target[128], host[64];
static int listener, client, warm, unsafe;
static uint64_t ttl;
static volatile sig_atomic_t quitting;
static void shutdown_requested(int sig) { quitting = 1; }

uint64_t fleet_clock(void) {
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1000ULL + t.tv_nsec / 1000000;
}
static int config(char *key, int fallback, int min, int max) {
	char *s = getenv(key), *end;
	if (!s)
		return fallback;
	long v = strtol(s, &end, 10);
	if (s == end || *end || v < min || v > max) {
		fprintf(stderr, "Invalid %s\n", key);
		exit(2);
	}
	return v;
}
int fleet_warm(void) { return warm; }
uint64_t fleet_ttl(void) { return ttl; }
uint64_t fleet_init(void) {
	chrome = getenv("CHROME");
	if (!chrome || *chrome != '/' || access(chrome, X_OK)) {
		fprintf(stderr, "Set CHROME to an absolute Chromium executable path\n");
		exit(2);
	}
	unsafe = config("UNSANDBOXED", 0, 0, 1);
	warm = config("WARM", 0, 0, 1);
	ttl = config("TTL", 60, 1, 3600) * 1000;
	int port = config("PORT", 9333, 1024, 65535);
	snprintf(host, sizeof host, "Host: 127.0.0.1:%d", port);
	struct sockaddr_in addr = {
		.sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
	listener = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
	setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &(int){1}, sizeof(int));
	if (bind(listener, (void *)&addr, sizeof addr) || listen(listener, 64) ||
		prctl(PR_SET_CHILD_SUBREAPER, 1)) {
		perror("init");
		exit(2);
	}
	signal(SIGPIPE, SIG_IGN);
	signal(SIGINT, shutdown_requested);
	signal(SIGTERM, shutdown_requested);
	return config("LIMIT", 2, 1, MAX);
}

// One bounded HTTP/1.1 header per socket. Reject browser origins and DNS aliases.
int fleet_request(int delay) {
	static struct pollfd fds[33];
	static char buf[33][4097];
	static size_t used[33];
	static uint64_t expires[33];
	static int initialized;
	if (!initialized) {
		for (int i = 0; i < 33; i++)
			fds[i] = (struct pollfd){i ? -1 : listener, POLLIN, 0};
		initialized = 1;
	}
	// Reap orphaned crash handlers without consuming a tracked Chrome exit.
	for (;;) {
		siginfo_t info = {0};
		if (waitid(P_ALL, 0, &info, WEXITED | WNOHANG | WNOWAIT) || !info.si_pid)
			break;
		int tracked = 0;
		for (int i = 0; i < MAX; i++)
			if (browsers[i].pid == info.si_pid)
				tracked = 1;
		if (tracked)
			break;
		waitpid(info.si_pid, NULL, 0);
	}
	target[0] = 0;
	if (quitting)
		return -1;
	poll(fds, 33, delay);
	if (quitting)
		return -1;
	for (int i = 1; i < 33; i++) {
		if (fds[i].fd < 0) {
			if (fds[0].revents) {
				fds[i].fd = accept4(listener, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
				expires[i] = fleet_clock() + 1000;
				used[i] = 0;
				fds[0].revents = 0;
			}
			continue;
		}
		if (fleet_clock() > expires[i]) {
			close(fds[i].fd);
			fds[i].fd = -1;
			continue;
		}
		if (!fds[i].revents)
			continue;
		client = fds[i].fd;
		ssize_t n = read(client, buf[i] + used[i], 4096 - used[i]);
		if (n <= 0) {
			close(client);
			fds[i].fd = -1;
			continue;
		}
		used[i] += n;
		buf[i][used[i]] = 0;
		if (!strstr(buf[i], "\r\n\r\n") && used[i] < 4096)
			continue;
		fds[i].fd = -1;
		if (!strstr(buf[i], "\r\n\r\n"))
			return 4;
		char *save, *line = strtok_r(buf[i], "\r\n", &save);
		if (!line || strlen(line) >= sizeof target)
			return 4;
		strcpy(target, line);
		int hosts = 0, header = 0;
		while ((line = strtok_r(NULL, "\r\n", &save))) {
			if (!strncasecmp(line, "Origin:", 7))
				return 4;
			if (!strcasecmp(line, host))
				hosts++;
			if (!strcasecmp(line, "X-Fleet: 1"))
				header = 1;
		}
		if (hosts != 1 || !header)
			return 4;
		if (!strcmp(target, "POST /sessions HTTP/1.1"))
			return 1;
		if (!strncmp(target, "DELETE /sessions/", 17))
			return 2;
		if (!strcmp(target, "GET /health HTTP/1.1"))
			return 3;
		return 4;
	}
	return 0;
}
int fleet_matches(uint64_t i) {
	char line[128];
	snprintf(line, sizeof line, "DELETE /sessions/%s HTTP/1.1", browsers[i].id);
	return !strcmp(target, line);
}
int fleet_reply(int fd, int code, uint64_t i) {
	if (!code)
		return client;
	if (!fd)
		fd = client;
	char body[512] = "", out[1024];
	if (code == 201)
		snprintf(body, sizeof body, "{\"id\":\"%s\",\"ws\":\"%s\"}", browsers[i].id, browsers[i].ws);
	if (code == 200)
		snprintf(body, sizeof body, "{\"ready\":%lu}", i);
	int n = snprintf(out, sizeof out,
					 "HTTP/1.1 %d Fleet\r\nContent-Type: application/json\r\nConnection: "
					 "close\r\nContent-Length: %zu\r\n\r\n%s",
					 code, strlen(body), body);
	int ok = write(fd, out, n) == n;
	close(fd);
	return ok;
}
static int unlink_entry(const char *path, const struct stat *st, int type, struct FTW *info) {
	return remove(path);
}
int fleet_launch(uint64_t i) {
	Browser *b = &browsers[i];
	unsigned char token[16];
	if (getrandom(token, 16, 0) != 16)
		return 0;
	for (int j = 0; j < 16; j++)
		sprintf(b->id + 2 * j, "%02x", token[j]);
	strcpy(b->dir, "/tmp/fleet-XXXXXX");
	if (!mkdtemp(b->dir))
		return 0;
	char profile[100];
	snprintf(profile, sizeof profile, "--user-data-dir=%s", b->dir);
	b->ws[0] = 0;
	pid_t parent = getpid();
	int pair[2];
	b->pipe = -1;
	if (warm && socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair)) {
		rmdir(b->dir);
		return 0;
	}
	b->pid = fork();
	if (!b->pid) {
		if (setsid() < 0 || prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent)
			_exit(1);
		int null = open("/dev/null", O_RDWR);
		for (int j = 0; j < 3; j++)
			dup2(null, j);
		if (warm) {
			if (dup2(pair[1], 3) < 0 || dup2(3, 4) < 0)
				_exit(1);
			close_range(5, ~0U, 0);
		} else {
			close_range(3, ~0U, 0);
		}
		if (clearenv() || setenv("HOME", b->dir, 1) || setenv("PATH", "/usr/bin:/bin", 1))
			_exit(1);
		char *argv[20] = {chrome,
						  profile,
						  "--headless",
						  "--remote-debugging-port=0",
						  "--no-first-run",
						  "--no-default-browser-check",
						  "--disable-background-networking",
						  "--disable-component-update",
						  "--disable-sync",
						  "--disable-extensions",
						  "--disable-dev-shm-usage",
						  "--disable-gpu",
						  "about:blank"};
		int argc = 0;
		while (argv[argc])
			argc++;
		if (warm)
			argv[argc++] = "--remote-debugging-pipe";
		if (unsafe)
			argv[argc++] = "--no-sandbox";
		execv(chrome, argv);
		_exit(127);
	}
	if (warm) {
		close(pair[1]);
		if (b->pid < 0)
			close(pair[0]);
		else {
			b->pipe = pair[0];
			b->used = 0;
			b->loaded = 0;
			static const char discover[] =
				"{\"id\":1,\"method\":\"Target.setDiscoverTargets\",\"params\":{\"discover\":true}}";
			send(b->pipe, discover, sizeof discover, MSG_DONTWAIT);
		}
	}
	if (b->pid < 0) {
		rmdir(b->dir);
		return 0;
	}
	return 1;
}
// Chrome frames pipe events with NUL. Only inspect the initial trusted blank page.
// Keep the pipe open for Chrome's lifetime, without subscribing during the lease.
static int blank_loaded(Browser *b) {

	ssize_t n = recv(b->pipe, b->event + b->used, sizeof b->event - b->used, MSG_DONTWAIT);
	if (n < 0)
		return 0;
	if (!n)
		return -1;
	b->used += n;
	char *end;
	while ((end = memchr(b->event, 0, b->used))) {
		if (strstr(b->event, "\"type\":\"page\"") && strstr(b->event, "\"title\":\"about:blank\"") &&
			strstr(b->event, "\"url\":\"about:blank\"")) {
			static const char stop[] =
				"{\"id\":2,\"method\":\"Target.setDiscoverTargets\",\"params\":{\"discover\":false}}";
			return send(b->pipe, stop, sizeof stop, MSG_DONTWAIT) == sizeof stop ? 1 : -1;
		}
		b->used -= end - b->event + 1;
		memmove(b->event, end + 1, b->used);
	}
	return 0;
}
int fleet_probe(uint64_t i) {
	Browser *b = &browsers[i];
	siginfo_t info = {0};
	if (waitid(P_PID, b->pid, &info, WEXITED | WNOHANG | WNOWAIT) || info.si_pid)
		return -1;
	if (b->pipe >= 0 && !b->loaded) {
		int result = blank_loaded(b);
		if (result <= 0)
			return result;
		b->loaded = 1;
	}
	if (b->ws[0])
		return 1;
	char path[128], suffix[64];
	snprintf(path, sizeof path, "%s/DevToolsActivePort", b->dir);
	FILE *f = fopen(path, "r");
	if (!f)
		return 0;
	int port;
	int ok = fscanf(f, "%5d /devtools/browser/%36[0-9a-f-]", &port, suffix) == 2 && strlen(suffix) == 36;
	fclose(f);
	if (ok) {

		snprintf(b->ws, sizeof b->ws, "ws://127.0.0.1:%d/devtools/browser/%s", port, suffix);
	}
	return ok;
}
void fleet_stop(uint64_t i) {
	Browser *b = &browsers[i];
	kill(-b->pid, SIGKILL);
	if (b->pipe >= 0)
		close(b->pipe);
	kill(b->pid, SIGKILL);
	while (waitpid(-b->pid, NULL, 0) > 0) {
	}
	waitpid(b->pid, NULL, 0);
	b->pid = 0;
	if (nftw(b->dir, unlink_entry, 32, FTW_DEPTH | FTW_PHYS))
		perror("profile cleanup");
}
