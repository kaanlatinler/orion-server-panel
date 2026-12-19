package hosting

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"orion/agent/internal/config"
	"orion/agent/internal/execx"
)

// Manager, Nginx ve site dizinlerini değiştiren tüm işlemleri sırayla yürütür.
type Manager struct {
	Cfg *config.Config
	mu  sync.Mutex
	// Run, komut çalıştırıcıdır (testlerde değiştirilebilir).
	Run func(ctx context.Context, timeout time.Duration, name string, args ...string) (execx.Result, error)
	// Resolve, programın kurulu olup olmadığını denetler (testlerde değiştirilebilir).
	Resolve func(name string) (string, error)
}

func NewManager(cfg *config.Config) *Manager {
	return &Manager{Cfg: cfg, Run: execx.Run, Resolve: execx.Resolve}
}

// OpError, kullanıcıya gösterilecek işlem hatasıdır.
type OpError struct{ Msg string }

func (e *OpError) Error() string { return e.Msg }

func opErr(format string, a ...any) error { return &OpError{Msg: fmt.Sprintf(format, a...)} }

func (m *Manager) confPaths(name string) (avail, enabled string) {
	file := "orion-" + name + ".conf"
	return filepath.Join(m.Cfg.NginxAvailableDir, file), filepath.Join(m.Cfg.NginxEnabledDir, file)
}

// ApplyResult, Apply sonucudur.
type ApplyResult struct {
	ConfigPath string `json:"configPath"`
	Changed    bool   `json:"changed"`
}

// Apply, site dizinlerini hazırlar, Nginx yapılandırmasını yazar, test eder ve yeniden yükler.
// Test veya reload başarısız olursa önceki yapılandırma geri yüklenir.
func (m *Manager) Apply(ctx context.Context, spec SiteSpec) (ApplyResult, error) {
	if err := spec.Validate(m.Cfg.SiteRoots); err != nil {
		return ApplyResult{}, opErr("%v", err)
	}
	if _, err := m.Resolve("nginx"); err != nil {
		return ApplyResult{}, opErr("Nginx kurulu değil: %v", err)
	}
	if spec.SSL {
		cert := filepath.Join(m.Cfg.LetsEncryptDir, "live", spec.Name, "fullchain.pem")
		if _, err := os.Stat(cert); err != nil {
			return ApplyResult{}, opErr("SSL sertifikası bulunamadı (%s). Önce sertifika oluşturun.", cert)
		}
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if err := m.prepareDirs(spec); err != nil {
		return ApplyResult{}, err
	}
	content, err := RenderNginx(spec, m.Cfg.AcmeRoot, m.Cfg.LetsEncryptDir, ipv6Available())
	if err != nil {
		return ApplyResult{}, opErr("yapılandırma üretilemedi: %v", err)
	}

	avail, enabled := m.confPaths(spec.Name)
	old, readErr := os.ReadFile(avail)
	hadOld := readErr == nil
	if hadOld && !strings.HasPrefix(string(old), Marker) {
		return ApplyResult{}, opErr("%s Orion tarafından oluşturulmamış; üzerine yazılmayacak", avail)
	}
	_, linkErr := os.Lstat(enabled)
	hadLink := linkErr == nil
	if hadOld && string(old) == content && hadLink {
		return ApplyResult{ConfigPath: avail, Changed: false}, nil
	}

	rollback := func() {
		if hadOld {
			_ = writeAtomic(avail, old, 0o644)
		} else {
			_ = os.Remove(avail)
		}
		if !hadLink {
			_ = os.Remove(enabled)
		}
	}

	if err := writeAtomic(avail, []byte(content), 0o644); err != nil {
		return ApplyResult{}, opErr("yapılandırma yazılamadı: %v", err)
	}
	if !hadLink {
		if err := os.Symlink(avail, enabled); err != nil {
			rollback()
			return ApplyResult{}, opErr("site etkinleştirilemedi: %v", err)
		}
	}
	if err := m.testAndReload(ctx); err != nil {
		rollback()
		// Geri alınan yapılandırmayı yeniden yükle (sessizce).
		_ = m.testAndReload(ctx)
		return ApplyResult{}, err
	}
	return ApplyResult{ConfigPath: avail, Changed: true}, nil
}

// RemoveResult, Remove sonucudur.
type RemoveResult struct {
	ArchivedTo string `json:"archivedTo,omitempty"`
}

// Remove, sitenin Nginx yapılandırmasını kaldırır; archiveFiles ise site dizinini çöp dizinine taşır (silmez).
func (m *Manager) Remove(ctx context.Context, name, rootPath string, archiveFiles bool) (RemoveResult, error) {
	if !ValidHostname(name) {
		return RemoveResult{}, opErr("geçersiz alan adı: %q", name)
	}
	if _, err := RootFor(m.Cfg.SiteRoots, name, rootPath); err != nil {
		return RemoveResult{}, opErr("%v", err)
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	avail, enabled := m.confPaths(name)
	old, readErr := os.ReadFile(avail)
	if readErr == nil && !strings.HasPrefix(string(old), Marker) {
		return RemoveResult{}, opErr("%s Orion tarafından oluşturulmamış; silinmeyecek", avail)
	}
	_ = os.Remove(enabled)
	_ = os.Remove(avail)
	if err := m.testAndReload(ctx); err != nil {
		// Geri yükle.
		if readErr == nil {
			_ = writeAtomic(avail, old, 0o644)
			_ = os.Symlink(avail, enabled)
			_ = m.testAndReload(ctx)
		}
		return RemoveResult{}, err
	}

	res := RemoveResult{}
	if archiveFiles {
		if _, err := os.Stat(rootPath); err == nil {
			if err := os.MkdirAll(m.Cfg.TrashDir, 0o700); err != nil {
				return res, opErr("çöp dizini oluşturulamadı: %v", err)
			}
			dst := filepath.Join(m.Cfg.TrashDir, fmt.Sprintf("%s-%s", name, time.Now().UTC().Format("20060102-150405")))
			if err := os.Rename(rootPath, dst); err != nil {
				return res, opErr("yapılandırma kaldırıldı ancak dosyalar taşınamadı: %v", err)
			}
			res.ArchivedTo = dst
		}
	}
	return res, nil
}

func (m *Manager) testAndReload(ctx context.Context) error {
	res, err := m.Run(ctx, 30*time.Second, "nginx", "-t", "-q")
	if err != nil {
		return opErr("nginx -t çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		return opErr("Nginx yapılandırma testi başarısız, değişiklik geri alındı:\n%s", strings.TrimSpace(res.Stderr))
	}
	if systemdAvailable() {
		res, err = m.Run(ctx, 30*time.Second, "systemctl", "reload", "nginx")
	} else {
		res, err = m.Run(ctx, 30*time.Second, "nginx", "-s", "reload")
	}
	if err != nil {
		return opErr("Nginx yeniden yüklenemedi: %v", err)
	}
	if res.ExitCode != 0 {
		return opErr("Nginx yeniden yüklenemedi (çalışıyor mu?):\n%s", strings.TrimSpace(res.Stderr))
	}
	return nil
}

func (m *Manager) prepareDirs(spec SiteSpec) error {
	uid, gid := lookupUser(m.Cfg.SiteUser)
	if err := os.MkdirAll(m.Cfg.AcmeRoot, 0o755); err != nil {
		return opErr("ACME dizini oluşturulamadı: %v", err)
	}
	if err := mkdirOwned(spec.RootPath, 0o755, uid, gid); err != nil {
		return err
	}
	// Sembolik bağlantı ile kök dışına çıkışı engelle.
	realRoot, err := filepath.EvalSymlinks(spec.RootPath)
	if err != nil || realRoot != spec.RootPath {
		return opErr("site kök dizini sembolik bağlantı olamaz: %s", spec.RootPath)
	}
	logs := filepath.Join(spec.RootPath, "logs")
	if err := os.MkdirAll(logs, 0o750); err != nil {
		return opErr("log dizini oluşturulamadı: %v", err)
	}
	if err := mkdirOwned(spec.DocumentRoot, 0o755, uid, gid); err != nil {
		return err
	}
	realDoc, err := filepath.EvalSymlinks(spec.DocumentRoot)
	if err != nil || CleanUnder(realRoot, realDoc) != nil {
		return opErr("document root site dizini dışına işaret ediyor: %s", spec.DocumentRoot)
	}
	return writePlaceholder(spec, uid, gid)
}

func mkdirOwned(p string, mode fs.FileMode, uid, gid int) error {
	if _, err := os.Stat(p); err == nil {
		return nil
	}
	if err := os.MkdirAll(p, mode); err != nil {
		return opErr("dizin oluşturulamadı %s: %v", p, err)
	}
	if uid >= 0 {
		_ = os.Chown(p, uid, gid)
	}
	return nil
}

func writePlaceholder(spec SiteSpec, uid, gid int) error {
	entries, err := os.ReadDir(spec.DocumentRoot)
	if err != nil || len(entries) > 0 {
		return nil
	}
	p := filepath.Join(spec.DocumentRoot, "index.html")
	html := `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>` + spec.Name + `</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#fafafa;color:#18181b}
main{text-align:center}h1{font-size:20px;font-weight:600}p{color:#71717a;font-size:14px}</style></head>
<body><main><h1>` + spec.Name + `</h1><p>Bu site Orion Server Panel ile yayında. İçerik henüz yüklenmedi.</p></main></body></html>
`
	if err := os.WriteFile(p, []byte(html), 0o644); err != nil {
		return opErr("varsayılan sayfa yazılamadı: %v", err)
	}
	if uid >= 0 {
		_ = os.Chown(p, uid, gid)
	}
	return nil
}

func writeAtomic(path string, data []byte, mode fs.FileMode) error {
	tmp := fmt.Sprintf("%s.orion-tmp-%d", path, time.Now().UnixNano())
	if err := os.WriteFile(tmp, data, mode); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func lookupUser(name string) (int, int) {
	u, err := user.Lookup(name)
	if err != nil {
		return -1, -1
	}
	uid, _ := strconv.Atoi(u.Uid)
	gid, _ := strconv.Atoi(u.Gid)
	return uid, gid
}

func systemdAvailable() bool {
	st, err := os.Stat("/run/systemd/system")
	return err == nil && st.IsDir()
}

func ipv6Available() bool {
	ln, err := net.Listen("tcp6", "[::1]:0")
	if err != nil {
		return false
	}
	_ = ln.Close()
	return true
}

// IsOpError, hatanın kullanıcıya gösterilebilir bir işlem hatası olup olmadığını döndürür.
func IsOpError(err error) (*OpError, bool) {
	var oe *OpError
	ok := errors.As(err, &oe)
	return oe, ok
}
