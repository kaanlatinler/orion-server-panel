//go:build linux

package hosting

import (
	"bufio"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// listeningServices, yerelde dinleyen TCP portlarını, onları açan sürecin
// systemd servis adıyla eşler (ör. 3104 -> "demo@qrmenu.service"). Yalnızca
// /proc okunur.
func listeningServices() map[int]portOwner {
	inodePort := map[string]int{}
	for _, f := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		fh, err := os.Open(f)
		if err != nil {
			continue
		}
		sc := bufio.NewScanner(fh)
		sc.Scan() // başlık
		for sc.Scan() {
			fields := strings.Fields(sc.Text())
			if len(fields) < 10 || fields[3] != "0A" { // 0A = LISTEN
				continue
			}
			local := fields[1]
			i := strings.LastIndex(local, ":")
			if i < 0 {
				continue
			}
			port, err := strconv.ParseInt(local[i+1:], 16, 32)
			if err != nil {
				continue
			}
			inodePort[fields[9]] = int(port)
		}
		fh.Close()
	}
	out := map[int]portOwner{}
	if len(inodePort) == 0 {
		return out
	}
	procs, _ := filepath.Glob("/proc/[0-9]*")
	for _, p := range procs {
		fds, err := os.ReadDir(filepath.Join(p, "fd"))
		if err != nil {
			continue
		}
		var unit string
		for _, fd := range fds {
			link, err := os.Readlink(filepath.Join(p, "fd", fd.Name()))
			if err != nil || !strings.HasPrefix(link, "socket:[") {
				continue
			}
			port, ok := inodePort[strings.TrimSuffix(strings.TrimPrefix(link, "socket:["), "]")]
			if !ok {
				continue
			}
			if _, done := out[port]; done {
				continue
			}
			if unit == "" {
				unit = serviceOf(p)
				if unit == "" {
					unit = "-"
				}
			}
			o := portOwner{Service: strings.TrimPrefix(unit, "-")}
			o.Dir, _ = os.Readlink(filepath.Join(p, "cwd"))
			out[port] = o
		}
	}
	return out
}

func serviceOf(procDir string) string {
	b, err := os.ReadFile(filepath.Join(procDir, "cgroup"))
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(b), "\n") {
		parts := strings.SplitN(line, ":", 3)
		if len(parts) != 3 {
			continue
		}
		segs := strings.Split(parts[2], "/")
		for i := len(segs) - 1; i >= 0; i-- {
			if strings.HasSuffix(segs[i], ".service") {
				return strings.TrimSuffix(segs[i], ".service")
			}
		}
	}
	return ""
}
