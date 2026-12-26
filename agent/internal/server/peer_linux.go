//go:build linux

package server

import (
	"fmt"
	"net"
	"os"
	"os/user"
	"path/filepath"
	"strconv"

	"golang.org/x/sys/unix"
)

// checkPeer, Unix socket karşı tarafının UID'ini SO_PEERCRED ile doğrular.
func (s *Server) checkPeer(c net.Conn) error {
	uc, ok := c.(*net.UnixConn)
	if !ok {
		return nil // TCP (yalnızca dev) — token denetimi yeterli
	}
	raw, err := uc.SyscallConn()
	if err != nil {
		return err
	}
	var cred *unix.Ucred
	var credErr error
	if err := raw.Control(func(fd uintptr) {
		cred, credErr = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
	}); err != nil {
		return err
	}
	if credErr != nil {
		return credErr
	}
	if s.cfg.Dev || s.allowedUIDs[cred.Uid] {
		return nil
	}
	return fmt.Errorf("uid %d izinli değil (pid %d)", cred.Uid, cred.Pid)
}

// secureSocket, socket dosyasını root:<grup> 0660 yapar.
func secureSocket(path, group string, dev bool) error {
	if dev {
		return os.Chmod(path, 0o600)
	}
	g, err := user.LookupGroup(group)
	if err != nil {
		return fmt.Errorf("socket grubu bulunamadı %q: %w", group, err)
	}
	gid, _ := strconv.Atoi(g.Gid)
	if err := os.Chown(path, 0, gid); err != nil {
		return err
	}
	// systemd RuntimeDirectory (ör. /run/orion) root:root 0750 oluşturulur; API kullanıcısının
	// socket'e ulaşabilmesi için dizinin grubu da socket grubuna verilir.
	if dir := filepath.Dir(path); filepath.Dir(dir) == "/run" {
		if err := os.Chown(dir, 0, gid); err != nil {
			return err
		}
		if err := os.Chmod(dir, 0o750); err != nil {
			return err
		}
	}
	return os.Chmod(path, 0o660)
}
