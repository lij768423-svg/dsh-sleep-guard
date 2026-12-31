// Every stand-in is this one small program. It hands its arguments and its three streams to the broker outside the sandbox
// and returns the exit code it gets back. What the stand-in does is in box.py and never comes near the model.
#include <errno.h>
#include <fcntl.h>
#include <mach-o/dyld.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
static char *buf; static size_t len, cap;
static void add(const char *s, size_t n) { if (len + n + 1 > cap) { cap = (len + n + 1) * 2; buf = realloc(buf, cap); } memcpy(buf + len, s, n); len += n; }
static void quoted(const char *s) {
  add("\"", 1);
  for (; *s; s++) { unsigned char c = *s; char e[8]; if (c == '"' || c == '\\') { e[0] = '\\'; e[1] = c; add(e, 2); } else if (c < 32) { snprintf(e, sizeof e, "\\u%04x", c); add(e, 6); } else add(s, 1); }
  add("\"", 1);
}
int main(int argc, char **argv) {
  char path[PATH_MAX], cwd[PATH_MAX], num[64]; uint32_t n = sizeof path; int s = -1;
  if (_NSGetExecutablePath(path, &n) || !getcwd(cwd, sizeof cwd)) return 1;
  for (int f = 0; f < 3; f++) if (fcntl(f, F_GETFD) < 0) open("/dev/null", O_RDWR);
  struct sockaddr_un a = {.sun_family = AF_UNIX}; strlcpy(a.sun_path, SOCK, sizeof a.sun_path);
  for (int i = 0; i < 100; i++) { s = socket(AF_UNIX, SOCK_STREAM, 0); if (!connect(s, (void *)&a, sizeof a)) break; close(s); s = -1; usleep(100000); }
  if (s < 0) return 1;
  fcntl(s, F_SETFD, FD_CLOEXEC);
  add("{\"argv\":[", 9); for (int i = 0; i < argc; i++) { if (i) add(",", 1); quoted(argv[i]); }
  add("],\"exe\":", 8); quoted(path); add(",\"cwd\":", 7); quoted(cwd); add(",\"pid\":", 7); snprintf(num, sizeof num, "%d}\n", getpid()); add(num, strlen(num));
  int fds[3] = {0, 1, 2}; char ctl[CMSG_SPACE(sizeof fds)] = {0}; struct iovec v = {buf, 1};
  struct msghdr m = {.msg_iov = &v, .msg_iovlen = 1, .msg_control = ctl, .msg_controllen = sizeof ctl};
  struct cmsghdr *c = CMSG_FIRSTHDR(&m); c->cmsg_level = SOL_SOCKET; c->cmsg_type = SCM_RIGHTS; c->cmsg_len = CMSG_LEN(sizeof fds); memcpy(CMSG_DATA(c), fds, sizeof fds);
  if (sendmsg(s, &m, 0) != 1) return 1;
  for (size_t at = 1; at < len;) { ssize_t w = write(s, buf + at, len - at); if (w <= 0) return 1; at += w; }
  size_t got = 0; ssize_t r; while (got < sizeof num - 1 && (r = read(s, num + got, sizeof num - 1 - got)) != 0) { if (r < 0) { if (errno == EINTR) continue; break; } got += r; }
  num[got] = 0; return got ? atoi(num) & 255 : 1;
}
