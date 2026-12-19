//go:build !windows

package hosting

import (
	"os"
	"strconv"
	"strings"
	"syscall"
)

const syscallNoFollow = syscall.O_NOFOLLOW

func readPid(path string) (int, bool) {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil || pid <= 1 {
		return 0, false
	}
	if syscall.Kill(pid, 0) != nil {
		return 0, false
	}
	return pid, true
}

func signalReload(pid int) error {
	if err := syscall.Kill(pid, syscall.SIGUSR2); err != nil {
		return opErr("PHP-FPM yeniden yüklenemedi: %v", err)
	}
	return nil
}

func statOwner(fi os.FileInfo) (uid, gid int, ok bool) {
	if sys, ok := fi.Sys().(*syscall.Stat_t); ok {
		return int(sys.Uid), int(sys.Gid), true
	}
	return 0, 0, false
}
