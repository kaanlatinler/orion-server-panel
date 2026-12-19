package hosting

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"orion/agent/internal/config"
)

func TestRenderNginxKinds(t *testing.T) {
	s := spec("/var/www")
	s.Kind = "php"
	if err := s.Validate([]string{"/var/www"}); err != nil {
		t.Fatal(err)
	}
	out, err := RenderNginx(s, "/a", "/le", false, "/run/php/orion-example.com.sock")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"fastcgi_pass unix:/run/php/orion-example.com.sock;", "try_files $uri $uri/ /index.php?$query_string;", "client_max_body_size 64m;"} {
		if !strings.Contains(out, want) {
			t.Errorf("php çıktısında %q yok", want)
		}
	}
	s.Kind, s.ProxyPort = "proxy", 3001
	if err := s.Validate([]string{"/var/www"}); err != nil {
		t.Fatal(err)
	}
	out, _ = RenderNginx(s, "/a", "/le", false, "")
	if !strings.Contains(out, "proxy_pass http://127.0.0.1:3001;") || strings.Contains(out, "root /var/www") {
		t.Errorf("proxy çıktısı hatalı:\n%s", out)
	}
	s.ProxyPort = 80
	if s.Validate([]string{"/var/www"}) == nil {
		t.Error("1024 altı port reddedilmeliydi")
	}
	s.Kind, s.ProxyPort, s.SPA = "static", 0, true
	_ = s.Validate([]string{"/var/www"})
	out, _ = RenderNginx(s, "/a", "/le", false, "")
	if !strings.Contains(out, "try_files $uri $uri/ /index.html;") {
		t.Error("SPA yönlendirmesi yok")
	}
}

func TestValidateEnvAndArgs(t *testing.T) {
	if validateEnv(map[string]string{"DB_HOST": "localhost", "API_KEY": "a=b c"}) != nil {
		t.Error("geçerli ortam değişkenleri reddedildi")
	}
	for _, bad := range []map[string]string{{"PORT": "1"}, {"LD_PRELOAD": "x"}, {"1A": "x"}, {"A": "x\ny"}, {"A-B": "x"}} {
		if validateEnv(bad) == nil {
			t.Errorf("%v reddedilmeliydi", bad)
		}
	}
	if validateArgs([]string{"node", "server.js"}) != nil {
		t.Error("geçerli komut reddedildi")
	}
	if validateArgs([]string{"node", "a\nExecStartPre=/bin/sh"}) == nil || validateArgs(nil) == nil {
		t.Error("kontrol karakteri veya boş komut reddedilmeliydi")
	}
}

func TestSystemdQuote(t *testing.T) {
	got := systemdQuote(`a"b\c%d$e`)
	if got != `"a\"b\\c%%d$$e"` {
		t.Errorf("beklenmeyen: %s", got)
	}
	if envQuote(`x"$y`) != `"x\"\$y"` {
		t.Errorf("env tırnaklama hatalı: %s", envQuote(`x"$y`))
	}
}

func TestUnitName(t *testing.T) {
	if UnitName("api.example.com") != "orion-app-api-example-com" {
		t.Error(UnitName("api.example.com"))
	}
	long := strings.Repeat("a", 60) + ".com"
	if n := UnitName(long); len(n) > 64 || !strings.HasPrefix(n, "orion-app-") {
		t.Errorf("uzun ad hatalı: %s", n)
	}
	if len(SiteUsername("example.com")) > 32 || SiteUsername("a.com") == SiteUsername("b.com") {
		t.Error("site kullanıcı adı hatalı")
	}
}

func TestResolveExe(t *testing.T) {
	root := t.TempDir()
	app := filepath.Join(root, "app")
	bin := filepath.Join(root, "rt", "bin")
	for _, d := range []string{app, bin, filepath.Join(app, "node_modules", ".bin")} {
		_ = os.MkdirAll(d, 0o755)
	}
	_ = os.WriteFile(filepath.Join(bin, "node"), []byte("#!/bin/true"), 0o755)
	_ = os.WriteFile(filepath.Join(app, "node_modules", ".bin", "next"), []byte("#!/bin/true"), 0o755)
	_ = os.WriteFile(filepath.Join(app, "start.sh"), []byte("#!/bin/true"), 0o755)
	rt := Runtime{ID: "node:22", Kind: "node", BinDir: bin, Managed: true}
	if p, err := resolveExe(rt, root, app, "node"); err != nil || p != filepath.Join(bin, "node") {
		t.Errorf("node: %v %s", err, p)
	}
	if _, err := resolveExe(rt, root, app, "next"); err != nil {
		t.Errorf("node_modules/.bin: %v", err)
	}
	if _, err := resolveExe(rt, root, app, "./start.sh"); err != nil {
		t.Errorf("göreli betik: %v", err)
	}
	for _, bad := range []string{"bash", "/bin/sh", "../../etc/x", "rm"} {
		if _, err := resolveExe(rt, root, app, bad); err == nil {
			t.Errorf("%s reddedilmeliydi", bad)
		}
	}
	sys := Runtime{ID: "node:system", Kind: "node", BinDir: "/usr/bin"}
	if _, err := resolveExe(sys, root, app, "bash"); err == nil {
		t.Error("sistem node dizinindeki bash reddedilmeliydi")
	}
}

func TestDeployValidate(t *testing.T) {
	cfg := config.Default()
	m := &Manager{Cfg: &cfg}
	base := DeployParams{Name: "example.com", RootPath: "/var/www/example.com", AppDir: "/var/www/example.com/app"}
	ok := base
	ok.Git = &GitParams{URL: "https://github.com/acme/site.git", Branch: "main", Token: "ghp_x"}
	if err := ok.validate(m); err != nil {
		t.Fatal(err)
	}
	bads := []func(p *DeployParams){
		func(p *DeployParams) { p.Git = &GitParams{URL: "http://github.com/a/b", Branch: "main"} },
		func(p *DeployParams) { p.Git = &GitParams{URL: "https://user:pw@github.com/a/b", Branch: "main"} },
		func(p *DeployParams) { p.Git = &GitParams{URL: "https://github.com/a/b", Branch: "--upload-pack=x"} },
		func(p *DeployParams) { p.Git = &GitParams{URL: "https://github.com/a/b", Branch: "a..b"} },
		func(p *DeployParams) { p.AppDir = "/var/www/example.com/logs" },
		func(p *DeployParams) { p.AppDir = "/var/www/other.com/app" },
		func(p *DeployParams) { p.BuildCommands = [][]string{{"npm", "run\nbuild"}} },
	}
	for i, f := range bads {
		p := base
		f(&p)
		if p.validate(m) == nil {
			t.Errorf("geçersiz deploy #%d kabul edildi", i)
		}
	}
}

func makeZip(t *testing.T, entries map[string]string) *os.File {
	t.Helper()
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	for name, body := range entries {
		f, _ := w.Create(name)
		_, _ = f.Write([]byte(body))
	}
	_ = w.Close()
	p := filepath.Join(t.TempDir(), "a.zip")
	_ = os.WriteFile(p, buf.Bytes(), 0o600)
	f, _ := os.Open(p)
	t.Cleanup(func() { f.Close() })
	return f
}

func TestExtractZip(t *testing.T) {
	dest := t.TempDir()
	f := makeZip(t, map[string]string{"proje-main/index.html": "hi", "proje-main/css/a.css": "x"})
	st, _ := f.Stat()
	n, _, err := extractZip(f, st.Size(), dest, true)
	if err != nil || n != 2 {
		t.Fatalf("%d %v", n, err)
	}
	if b, _ := os.ReadFile(filepath.Join(dest, "css", "a.css")); string(b) != "x" {
		t.Error("üst klasör atlanmadı")
	}

	evil := makeZip(t, map[string]string{"../../etc/evil": "x"})
	st, _ = evil.Stat()
	if _, _, err := extractZip(evil, st.Size(), t.TempDir(), false); err == nil {
		t.Error("zip-slip reddedilmeliydi")
	}

	// Hedefte önceden var olan sembolik bağlantı üzerinden yazma reddedilmeli.
	dest2 := t.TempDir()
	outside := t.TempDir()
	_ = os.Symlink(outside, filepath.Join(dest2, "sub"))
	z := makeZip(t, map[string]string{"sub/x.txt": "x"})
	st, _ = z.Stat()
	if _, _, err := extractZip(z, st.Size(), dest2, false); err == nil {
		t.Error("sembolik bağlantı üzerinden yazma reddedilmeliydi")
	}
	if _, err := os.Stat(filepath.Join(outside, "x.txt")); err == nil {
		t.Error("dosya hedef dışına yazıldı")
	}
}

func TestCleanRel(t *testing.T) {
	ok := map[string]string{"": ".", "/": ".", "public_html": "public_html", "/a/b/": "a/b", "a//b/./c": "a/b/c"}
	for in, want := range ok {
		got, err := CleanRel(in)
		if err != nil || got != want {
			t.Errorf("CleanRel(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"../etc", "a/../../b", "a/..", "a\x00b", "a\\b", "a\nb"} {
		if _, err := CleanRel(bad); err == nil {
			t.Errorf("CleanRel(%q) kabul edildi", bad)
		}
	}
}

func TestFSRequestValidate(t *testing.T) {
	s := "x"
	bad := []FSRequest{
		{Action: "rm"},
		{Action: "delete", Paths: []string{"."}},
		{Action: "delete"},
		{Action: "write", Path: "logs/access.log", Content: &s},
		{Action: "write", Path: "a.txt"},
		{Action: "list", Path: ".", Content: &s},
		{Action: "rename", Path: "a", To: "logs/a"},
		{Action: "mkdir", Path: "."},
		{Action: "zip", Paths: []string{"a"}},
	}
	for i, r := range bad {
		if err := r.validate(); err == nil {
			t.Errorf("%d: geçersiz istek kabul edildi: %+v", i, r)
		}
	}
	good := []FSRequest{
		{Action: "list", Path: "/"},
		{Action: "list", Path: "logs"},
		{Action: "read", Path: "logs/access.log"},
		{Action: "write", Path: "public_html/index.html", Content: &s},
		{Action: "zip", Paths: []string{"public_html"}, To: "public_html/yedek.zip"},
		{Action: "unzip", Path: "public_html/a.zip", To: "."},
	}
	for i, r := range good {
		if err := r.validate(); err != nil {
			t.Errorf("%d: geçerli istek reddedildi: %v", i, err)
		}
	}
}

func TestSiteLogParsing(t *testing.T) {
	data := []byte(`1.2.3.4 - - [19/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 12 "-" "curl"
1.2.3.4 - - [19/Dec/2026:10:05:00 +0000] "GET /x HTTP/1.1" 404 12 "-" "curl"
1.2.3.4 - - [19/Dec/2026:10:10:00 +0000] "GET /boom HTTP/1.1" 502 12 "-" "curl"
`)
	all := FilterLogLines("access", data, SiteLogQuery{})
	if len(all) != 3 || all[1].Level != "warn" || all[2].Level != "error" || all[0].Time != "2026-12-19T10:00:00Z" {
		t.Fatalf("access: %+v", all)
	}
	since, _ := time.Parse(time.RFC3339, "2026-12-19T10:04:00Z")
	until, _ := time.Parse(time.RFC3339, "2026-12-19T10:06:00Z")
	if got := FilterLogLines("access", data, SiteLogQuery{Since: since, Until: until}); len(got) != 1 || !strings.Contains(got[0].Text, "/x") {
		t.Fatalf("tarih aralığı: %+v", got)
	}
	if got := FilterLogLines("access", data, SiteLogQuery{MinLevel: 3}); len(got) != 1 {
		t.Fatalf("seviye: %+v", got)
	}
	php := []byte("[19-Dec-2026 10:00:00 UTC] PHP Fatal error:  boom in /x.php:3\nStack trace:\n#0 {main}\n[19-Dec-2026 10:01:00 UTC] PHP Warning:  hmm\n")
	got := FilterLogLines("php", php, SiteLogQuery{MinLevel: 3})
	if len(got) != 3 || got[1].Text != "Stack trace:" || got[1].Level != "error" {
		t.Fatalf("php çok satırlı: %+v", got)
	}
	if got := FilterLogLines("php", php, SiteLogQuery{Grep: "HMM"}); len(got) != 1 {
		t.Fatalf("grep: %+v", got)
	}
	_, lvl := ParseLogLine("error", "2026/12/19 10:00:00 [crit] 1#1: x")
	if lvl != "error" {
		t.Fatalf("error seviyesi: %s", lvl)
	}
}
