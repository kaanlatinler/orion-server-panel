//go:build !linux

package server

import (
	"errors"
	"net"
)

func (s *Server) checkPeer(c net.Conn) error {
	if _, ok := c.(*net.UnixConn); ok && !s.cfg.Dev {
		return errors.New("unix socket eş kimlik doğrulaması bu platformda desteklenmiyor")
	}
	return nil
}

func secureSocket(path, group string, dev bool) error {
	if !dev {
		return errors.New("production modu yalnızca Linux'ta desteklenir")
	}
	return nil
}
