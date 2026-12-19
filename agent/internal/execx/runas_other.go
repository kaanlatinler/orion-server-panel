//go:build !linux

package execx

import (
	"os"
	"syscall"
)

func sysProcAttr(Identity) *syscall.SysProcAttr { return nil }

func killGroup(pid int) {
	if p, err := os.FindProcess(pid); err == nil {
		_ = p.Kill()
	}
}
