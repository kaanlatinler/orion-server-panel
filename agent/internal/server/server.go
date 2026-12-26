// Package server, agent'ın HTTP-over-Unix-socket sunucusudur.
package server

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/user"
	"strconv"
	"strings"
	"time"

	"orion/agent/internal/config"
	"orion/agent/internal/ops"
)

const (
	maxBodyBytes = 6 << 20
	callTimeout  = 2 * time.Hour
)

type ctxKey int

const connKey ctxKey = 0

// Server, agent API sunucusudur.
type Server struct {
	cfg         *config.Config
	reg         *ops.Registry
	log         *slog.Logger
	allowedUIDs map[uint32]bool
	http        *http.Server
	mux         *http.ServeMux
}

func New(cfg *config.Config, reg *ops.Registry, log *slog.Logger) (*Server, error) {
	s := &Server{cfg: cfg, reg: reg, log: log, allowedUIDs: map[uint32]bool{0: true}}
	for _, name := range cfg.AllowedUsers {
		u, err := user.Lookup(name)
		if err != nil {
			if cfg.Dev {
				continue
			}
			return nil, fmt.Errorf("izinli kullanıcı bulunamadı %q: %w", name, err)
		}
		uid, _ := strconv.ParseUint(u.Uid, 10, 32)
		s.allowedUIDs[uint32(uid)] = true
	}
	mux := http.NewServeMux()
	s.mux = mux
	mux.HandleFunc("POST /v1/call", s.handleCall)
	mux.HandleFunc("GET /v1/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	s.http = &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       60 * time.Second,
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			return context.WithValue(ctx, connKey, c)
		},
	}
	return s, nil
}

// Listen, yapılandırılmış adreste dinlemeye başlar.
func (s *Server) Listen() (net.Listener, error) {
	switch {
	case strings.HasPrefix(s.cfg.Listen, "unix://"):
		path := strings.TrimPrefix(s.cfg.Listen, "unix://")
		if err := removeStaleSocket(path); err != nil {
			return nil, err
		}
		ln, err := net.Listen("unix", path)
		if err != nil {
			return nil, err
		}
		if err := secureSocket(path, s.cfg.SocketGroup, s.cfg.Dev); err != nil {
			ln.Close()
			return nil, err
		}
		return ln, nil
	case strings.HasPrefix(s.cfg.Listen, "tcp://"):
		return net.Listen("tcp", strings.TrimPrefix(s.cfg.Listen, "tcp://"))
	}
	return nil, fmt.Errorf("desteklenmeyen listen: %s", s.cfg.Listen)
}

func (s *Server) Serve(ln net.Listener) error {
	err := s.http.Serve(ln)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func (s *Server) Shutdown(ctx context.Context) error { return s.http.Shutdown(ctx) }

// Handler, testler için HTTP işleyicisini döndürür.
func (s *Server) Handler() http.Handler { return s.http.Handler }

type callRequest struct {
	Op     string          `json:"op"`
	Params json.RawMessage `json:"params"`
}

// guard, bağlanan süreci (SO_PEERCRED) ve token'ı doğrular.
func (s *Server) guard(w http.ResponseWriter, r *http.Request) bool {
	if c, ok := r.Context().Value(connKey).(net.Conn); ok {
		if err := s.checkPeer(c); err != nil {
			s.log.Warn("yetkisiz bağlantı reddedildi", "err", err)
			writeErr(w, http.StatusForbidden, &ops.Error{Code: "FORBIDDEN", Message: "bağlantıya izin verilmedi"})
			return false
		}
	}
	if !s.authorized(r.Header.Get("Authorization")) {
		writeErr(w, http.StatusUnauthorized, &ops.Error{Code: "UNAUTHORIZED", Message: "geçersiz token"})
		return false
	}
	return true
}

// BackupOpener, indirilecek yedeği açar.
type BackupOpener func(kind, id string) (*os.File, os.FileInfo, error)

// HandleBackupDownload, yedek dosyalarını akış olarak sunan uç noktayı ekler. Yol yalnızca
// tür ve kimlikten türetilir; istemci dosya yolu gönderemez.
func (s *Server) HandleBackupDownload(open BackupOpener) {
	s.mux.HandleFunc("GET /v1/backups/{kind}/{id}", func(w http.ResponseWriter, r *http.Request) {
		if !s.guard(w, r) {
			return
		}
		f, st, err := open(r.PathValue("kind"), r.PathValue("id"))
		if err != nil {
			writeErr(w, http.StatusNotFound, ops.NotFound("%v", err))
			return
		}
		defer f.Close()
		s.log.Info("yedek indiriliyor", "kind", r.PathValue("kind"), "id", r.PathValue("id"), "size", st.Size())
		w.Header().Set("Content-Type", "application/octet-stream")
		http.ServeContent(w, r, "", st.ModTime(), f)
	})
}

// HandleRootDownload, dosya yöneticisi indirmelerini akış olarak sunar. Yollar agent'ta yeniden doğrulanır.
func (s *Server) HandleRootDownload(serve func(w http.ResponseWriter, r *http.Request, paths []string) error) {
	s.mux.HandleFunc("GET /v1/rootfs/download", func(w http.ResponseWriter, r *http.Request) {
		if !s.guard(w, r) {
			return
		}
		if err := serve(w, r, r.URL.Query()["path"]); err != nil {
			writeErr(w, http.StatusUnprocessableEntity, ops.Failed("%v", err))
		}
	})
}

func (s *Server) handleCall(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	if !s.guard(w, r) {
		return
	}

	var req callRequest
	if err := ops.DecodeStrict(mustRead(w, r), &req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if req.Op == "" || len(req.Op) > 64 {
		writeErr(w, http.StatusBadRequest, ops.InvalidParams("op gerekli"))
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), callTimeout)
	defer cancel()
	data, err := s.reg.Call(ctx, req.Op, req.Params)
	dur := time.Since(start)
	if err != nil {
		var oe *ops.Error
		if !errors.As(err, &oe) {
			oe = ops.Failed("%v", err)
		}
		status := http.StatusUnprocessableEntity
		if oe.Code == "UNKNOWN_OP" {
			status = http.StatusNotFound
		}
		s.log.Info("işlem başarısız", "op", req.Op, "code", oe.Code, "dur", dur)
		writeErr(w, status, oe)
		return
	}
	if !strings.HasPrefix(req.Op, "system.metrics") {
		s.log.Info("işlem", "op", req.Op, "dur", dur)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": data})
}

func (s *Server) authorized(header string) bool {
	token, ok := strings.CutPrefix(header, "Bearer ")
	if !ok {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(token), []byte(s.cfg.Token)) == 1
}

func mustRead(w http.ResponseWriter, r *http.Request) json.RawMessage {
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	var raw json.RawMessage
	if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
		return json.RawMessage(`"invalid"`)
	}
	return raw
}

func writeErr(w http.ResponseWriter, status int, err error) {
	var oe *ops.Error
	if !errors.As(err, &oe) {
		oe = &ops.Error{Code: "BAD_REQUEST", Message: err.Error()}
	}
	writeJSON(w, status, map[string]any{"ok": false, "error": oe})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func removeStaleSocket(path string) error {
	st, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if st.Mode()&os.ModeSocket == 0 {
		return fmt.Errorf("%s bir socket değil, silinmeyecek", path)
	}
	return os.Remove(path)
}
