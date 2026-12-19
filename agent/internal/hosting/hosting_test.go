package hosting

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"orion/agent/internal/config"
	"orion/agent/internal/execx"
)

func TestValidHostname(t *testing.T) {
	good := []string{"oriondevelopment.com.tr", "api.oriondevelopment.com.tr", "a.io", "xn--mnchen-3ya.de", "a-b.example.com"}
	bad := []string{"", "localhost", "Example.com", "-a.com", "a-.com", "a..com", "a.com.", "a.c", "a.123", "a b.com", "a.com;evil", "a.com{", "*.a.com", "a_b.com", strings.Repeat("a", 64) + ".com"}
	for _, h := range good {
		if !ValidHostname(h) {
			t.Errorf("%q geçerli olmalı", h)
		}
	}
	for _, h := range bad {
		if ValidHostname(h) {
			t.Errorf("%q reddedilmeli", h)
		}
	}
}

func TestCleanUnder(t *testing.T) {
	base := "/var/www/a.com"
	ok := []string{"/var/www/a.com", "/var/www/a.com/public_html", "/var/www/a.com/public_html/public"}
	bad := []string{"/var/www/b.com", "/var/www/a.com/../b.com", "/var/www/a.com//x", "/etc", "relative", "/var/www/a.com/x y", "/var/www/a.com/$(id)", "/var/www/a.com/x;y"}
	for _, p := range ok {
		if err := CleanUnder(base, p); err != nil {
			t.Errorf("%q kabul edilmeli: %v", p, err)
		}
	}
	for _, p := range bad {
		if CleanUnder(base, p) == nil {
			t.Errorf("%q reddedilmeli", p)
		}
	}
}

func spec(root string) SiteSpec {
	return SiteSpec{
		Name:         "example.com",
		ServerNames:  []string{"example.com", "www.example.com"},
		RootPath:     filepath.Join(root, "example.com"),
		DocumentRoot: filepath.Join(root, "example.com", "public_html"),
		Enabled:      true,
	}
}

func TestSiteSpecRejectsEscapes(t *testing.T) {
	roots := []string{"/var/www"}
	s := spec("/var/www")
	if err := s.Validate(roots); err != nil {
		t.Fatal(err)
	}
	cases := map[string]func(*SiteSpec){
		"kök dışı rootPath":      func(s *SiteSpec) { s.RootPath = "/etc/example.com" },
		"başka site rootPath":    func(s *SiteSpec) { s.RootPath = "/var/www/other.com" },
		"docroot kaçışı":         func(s *SiteSpec) { s.DocumentRoot = "/var/www/example.com/../other.com" },
		"docroot logs":           func(s *SiteSpec) { s.DocumentRoot = "/var/www/example.com/logs" },
		"server_name enjeksiyon": func(s *SiteSpec) { s.ServerNames = []string{"example.com", "a.com; include /etc/passwd"} },
		"ilk ad farklı":          func(s *SiteSpec) { s.ServerNames = []string{"www.example.com"} },
		"bilinmeyen tür":         func(s *SiteSpec) { s.Kind = "proxy" },
		"ssl olmadan hsts":       func(s *SiteSpec) { s.HSTS = true },
	}
	for name, mut := range cases {
		s := spec("/var/www")
		mut(&s)
		if s.Validate(roots) == nil {
			t.Errorf("%s reddedilmeliydi", name)
		}
	}
}

func TestRenderNginx(t *testing.T) {
	s := spec("/var/www")
	s.Kind = "static"
	out, err := RenderNginx(s, "/var/www/letsencrypt", "/etc/letsencrypt", false, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{Marker, "server_name example.com www.example.com;", "root /var/www/example.com/public_html;", "/.well-known/acme-challenge/"} {
		if !strings.Contains(out, want) {
			t.Errorf("çıktıda %q yok:\n%s", want, out)
		}
	}
	if strings.Contains(out, "443") || strings.Contains(out, "[::]") {
		t.Error("SSL/IPv6 kapalıyken 443 veya [::] olmamalı")
	}

	s.SSL, s.ForceHTTPS, s.HSTS = true, true, true
	out, _ = RenderNginx(s, "/var/www/letsencrypt", "/etc/letsencrypt", true, "")
	for _, want := range []string{"listen 443 ssl http2;", "listen [::]:80;", "return 301 https://$host$request_uri;", "/etc/letsencrypt/live/example.com/fullchain.pem", "Strict-Transport-Security"} {
		if !strings.Contains(out, want) {
			t.Errorf("SSL çıktısında %q yok", want)
		}
	}

	s.Enabled = false
	out, _ = RenderNginx(s, "/var/www/letsencrypt", "/etc/letsencrypt", false, "")
	if !strings.Contains(out, "return 503") || strings.Contains(out, "root /var/www/example.com/public_html") {
		t.Error("devre dışı site 503 döndürmeli ve içerik sunmamalı")
	}
}

type fakeRunner struct {
	calls    []string
	failTest bool
}

func (f *fakeRunner) run(_ context.Context, _ time.Duration, name string, args ...string) (execx.Result, error) {
	f.calls = append(f.calls, name+" "+strings.Join(args, " "))
	if name == "nginx" && len(args) > 0 && args[0] == "-t" && f.failTest {
		return execx.Result{ExitCode: 1, Stderr: "nginx: [emerg] unexpected }"}, nil
	}
	return execx.Result{}, nil
}

func newTestManager(t *testing.T) (*Manager, *fakeRunner, string) {
	t.Helper()
	dir := t.TempDir()
	cfg := config.Default()
	cfg.SiteRoots = []string{filepath.Join(dir, "www")}
	cfg.NginxAvailableDir = filepath.Join(dir, "avail")
	cfg.NginxEnabledDir = filepath.Join(dir, "enabled")
	cfg.AcmeRoot = filepath.Join(dir, "acme")
	cfg.LetsEncryptDir = filepath.Join(dir, "le")
	cfg.TrashDir = filepath.Join(dir, "trash")
	cfg.SiteUser = "nonexistent-user-orion"
	for _, d := range []string{cfg.NginxAvailableDir, cfg.NginxEnabledDir, cfg.SiteRoots[0]} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	f := &fakeRunner{}
	m := &Manager{Cfg: &cfg, Run: f.run, Resolve: func(string) (string, error) { return "/usr/sbin/nginx", nil }, Jobs: NewJobs()}
	m.Identity = func(context.Context, string, string) (SiteIdentity, error) {
		return SiteIdentity{User: "test", UID: os.Getuid(), GID: os.Getgid()}, nil
	}
	return m, f, cfg.SiteRoots[0]
}

func TestApplyCreatesSiteAndIsIdempotent(t *testing.T) {
	m, f, root := newTestManager(t)
	s := spec(root)
	res, err := m.Apply(context.Background(), s)
	if err != nil || !res.Changed {
		t.Fatalf("apply başarısız: %v %+v", err, res)
	}
	if _, err := os.Stat(filepath.Join(s.DocumentRoot, "index.html")); err != nil {
		t.Error("varsayılan index.html oluşturulmalı")
	}
	if _, err := os.Lstat(filepath.Join(m.Cfg.NginxEnabledDir, "orion-example.com.conf")); err != nil {
		t.Error("sites-enabled bağlantısı oluşturulmalı")
	}
	n := len(f.calls)
	res, err = m.Apply(context.Background(), s)
	if err != nil || res.Changed || len(f.calls) != n {
		t.Fatalf("değişiklik yokken nginx yeniden yüklenmemeli: %+v %v", res, err)
	}
}

func TestApplyRollsBackOnFailedTest(t *testing.T) {
	m, f, root := newTestManager(t)
	s := spec(root)
	if _, err := m.Apply(context.Background(), s); err != nil {
		t.Fatal(err)
	}
	avail := filepath.Join(m.Cfg.NginxAvailableDir, "orion-example.com.conf")
	before, _ := os.ReadFile(avail)

	f.failTest = true
	s.Enabled = false
	_, err := m.Apply(context.Background(), s)
	if err == nil || !strings.Contains(err.Error(), "geri alındı") {
		t.Fatalf("test hatası raporlanmalı: %v", err)
	}
	after, _ := os.ReadFile(avail)
	if string(before) != string(after) {
		t.Error("başarısız testten sonra önceki yapılandırma geri yüklenmeli")
	}
}

func TestApplyNewSiteRollbackRemovesFiles(t *testing.T) {
	m, f, root := newTestManager(t)
	f.failTest = true
	if _, err := m.Apply(context.Background(), spec(root)); err == nil {
		t.Fatal("hata bekleniyordu")
	}
	if _, err := os.Stat(filepath.Join(m.Cfg.NginxAvailableDir, "orion-example.com.conf")); !os.IsNotExist(err) {
		t.Error("yeni site geri alındığında yapılandırma dosyası kalmamalı")
	}
	if _, err := os.Lstat(filepath.Join(m.Cfg.NginxEnabledDir, "orion-example.com.conf")); !os.IsNotExist(err) {
		t.Error("yeni site geri alındığında bağlantı kalmamalı")
	}
}

func TestApplyRefusesForeignConfig(t *testing.T) {
	m, _, root := newTestManager(t)
	avail := filepath.Join(m.Cfg.NginxAvailableDir, "orion-example.com.conf")
	_ = os.WriteFile(avail, []byte("server { }"), 0o644)
	if _, err := m.Apply(context.Background(), spec(root)); err == nil {
		t.Fatal("Orion'a ait olmayan dosyanın üzerine yazılmamalı")
	}
}

func TestDocumentRootSymlinkEscapeBlocked(t *testing.T) {
	m, _, root := newTestManager(t)
	s := spec(root)
	_ = os.MkdirAll(s.RootPath, 0o755)
	outside := t.TempDir()
	if err := os.Symlink(outside, s.DocumentRoot); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Apply(context.Background(), s); err == nil {
		t.Fatal("site dışına işaret eden sembolik bağlantı reddedilmeli")
	}
}

func TestRemoveArchivesFiles(t *testing.T) {
	m, _, root := newTestManager(t)
	s := spec(root)
	if _, err := m.Apply(context.Background(), s); err != nil {
		t.Fatal(err)
	}
	res, err := m.Remove(context.Background(), s.Name, s.RootPath, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.RootPath); !os.IsNotExist(err) {
		t.Error("site dizini taşınmalı")
	}
	if _, err := os.Stat(filepath.Join(res.ArchivedTo, "public_html", "index.html")); err != nil {
		t.Errorf("dosyalar arşivde olmalı: %v", err)
	}
	if _, err := m.Remove(context.Background(), s.Name, "/etc", false); err == nil {
		t.Error("izinli kök dışındaki yol reddedilmeli")
	}
}

func TestFriendlyCertbotError(t *testing.T) {
	cases := map[string]string{
		"Detail: DNS problem: NXDOMAIN looking up A for x.com": "DNS",
		"Timeout during connect (likely firewall problem)":     "80",
		"too many certificates already issued":                 "limit",
		"Invalid response from http://x.com/.well-known":       "Doğrulama",
	}
	for in, want := range cases {
		if got := FriendlyCertbotError(in); !strings.Contains(got, want) {
			t.Errorf("%q için %q içeren mesaj beklenirdi, alınan: %q", in, want, got)
		}
	}
}
