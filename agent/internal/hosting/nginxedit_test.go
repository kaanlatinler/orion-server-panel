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

func nginxLab(t *testing.T) (*Manager, func(name, body string) string, *bool) {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	etc := filepath.Join(dir, "etc", "nginx")
	cfg := config.Default()
	cfg.NginxAvailableDir, cfg.NginxEnabledDir = filepath.Join(etc, "sites-available"), filepath.Join(etc, "sites-enabled")
	cfg.AcmeRoot, cfg.LetsEncryptDir = filepath.Join(dir, "acme"), filepath.Join(dir, "le")
	cfg.BackupDir = filepath.Join(dir, "backups", "orion", "backups")
	for _, d := range []string{cfg.NginxAvailableDir, cfg.NginxEnabledDir, filepath.Join(etc, "conf.d"), filepath.Join(etc, "snippets")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write := func(name, body string) string {
		p := filepath.Join(etc, name)
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	write("nginx.conf", "events {}\nhttp {\n  include /nope/*.conf;\n  include conf.d/*.conf;\n  include "+cfg.NginxEnabledDir+"/*;\n}\nstream { server { listen 5000; } }\n")
	m := NewManager(&cfg)
	fail := false
	m.Resolve = func(string) (string, error) { return "/bin/true", nil }
	m.Run = func(_ context.Context, _ time.Duration, name string, args ...string) (execx.Result, error) {
		if name == "nginx" && len(args) > 0 && args[0] == "-t" && fail {
			return execx.Result{ExitCode: 1, Stderr: "test hatası"}, nil
		}
		return execx.Result{}, nil
	}
	return m, write, &fail
}

const shopConf = `# elle yazıldı; # server { }
upstream app { server 127.0.0.1:3000; }
server {
    listen 80;
    server_name shop.ornek.com.tr www.ornek.com.tr; # adlar
    root "/srv/my shop";
    add_header X-Test "a;b{c}#d";
    location ~ \.php$ { include snippets/php.conf; }
}
server { listen 80; server_name ornek.com.tr; location / { proxy_pass http://app; } }
`

func TestNginxDiscoveryFollowsIncludes(t *testing.T) {
	m, write, _ := nginxLab(t)
	write("conf.d/shop.conf", shopConf)
	write("snippets/php.conf", "fastcgi_pass unix:/run/php/x.sock;")
	write("sites-available/old", "server { listen 80; server_name old.example.com; root /var/www/old; }")
	sites, err := m.ExternalSites()
	if err != nil {
		t.Fatal(err)
	}
	by := map[string]ExternalSite{}
	for _, s := range sites {
		by[s.Hostname] = s
	}
	if len(by) != 3 {
		t.Fatalf("3 site bekleniyordu: %+v", sites)
	}
	s := by["shop.ornek.com.tr"]
	if s.Kind != "php" || s.Root != "/srv/my shop" || s.Domain != "ornek.com.tr" || !s.Subdomain || !s.Enabled {
		t.Fatalf("%+v", s)
	}
	if d := by["ornek.com.tr"]; d.Kind != "proxy" || d.Port != 3000 || d.Subdomain {
		t.Fatalf("%+v", d)
	}
	if by["old.example.com"].Enabled {
		t.Fatal("sites-available dosyası etkin görünmemeli")
	}
}

func TestEditExternalSiteKeepsRest(t *testing.T) {
	m, write, fail := nginxLab(t)
	p := write("conf.d/shop.conf", shopConf)
	root := t.TempDir()
	al := []string{"yeni.ornek.com.tr"}
	*fail = true
	if _, err := m.EditExternalSite(context.Background(), SiteEdit{Hostname: "shop.ornek.com.tr", Root: &root}); err == nil {
		t.Fatal("nginx -t hatası dönmeliydi")
	}
	if b, _ := os.ReadFile(p); string(b) != shopConf {
		t.Fatal("başarısız değişiklik geri alınmadı")
	}
	*fail = false
	r, err := m.EditExternalSite(context.Background(), SiteEdit{Hostname: "shop.ornek.com.tr", Root: &root, Aliases: &al})
	if err != nil || r.BackupID == "" {
		t.Fatalf("%+v %v", r, err)
	}
	want := strings.Replace(strings.Replace(shopConf, `"/srv/my shop"`, root, 1), "www.ornek.com.tr;", "yeni.ornek.com.tr;", 1)
	if b, _ := os.ReadFile(p); string(b) != want {
		t.Fatalf("beklenmeyen içerik:\n%s", b)
	}
	c, err := m.ReadSnapshot(r.BackupID)
	if err != nil || c.Content != shopConf {
		t.Fatalf("yedek eski içeriği taşımalı: %v", err)
	}
	if _, err := m.EditExternalSite(context.Background(), SiteEdit{Hostname: "shop.ornek.com.tr", Aliases: &[]string{"x.com; include /etc/passwd"}}); err == nil {
		t.Fatal("enjeksiyon reddedilmeli")
	}
	if _, err := m.EditExternalSite(context.Background(), SiteEdit{Hostname: "shop.ornek.com.tr", Aliases: &[]string{"ornek.com.tr"}}); err == nil {
		t.Fatal("başka sitenin adı reddedilmeli")
	}
}

func TestRemoveOnlyOwnServerBlock(t *testing.T) {
	m, write, _ := nginxLab(t)
	p := write("conf.d/shop.conf", shopConf)
	if _, err := m.RemoveExternalSite(context.Background(), "shop.ornek.com.tr"); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(p)
	if strings.Contains(string(b), "my shop") || !strings.Contains(string(b), "server_name ornek.com.tr;") || !strings.Contains(string(b), "upstream app") {
		t.Fatalf("%s", b)
	}
	if _, err := m.RemoveExternalSite(context.Background(), "ornek.com.tr"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatal("son site kaldırılınca dosya da kalkmalı")
	}
	snaps, _ := m.ConfigSnapshots(p, 0)
	if len(snaps) != 2 {
		t.Fatalf("2 yedek bekleniyordu: %d", len(snaps))
	}
	if _, err := m.RestoreSnapshot(context.Background(), snaps[0].ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p); err != nil {
		t.Fatal("yedekten geri gelmeliydi")
	}
}

func TestNginxFileOwnershipAndToggle(t *testing.T) {
	m, write, _ := nginxLab(t)
	ctx := context.Background()
	managed := write("sites-available/orion-a.com.conf", Marker+"\nserver { server_name a.com; }")
	panel := write("sites-available/orion-panel.conf", PanelMarkerPrefix+" x\nserver { server_name p.com; }")
	for _, p := range []string{managed, panel, "/etc/passwd", filepath.Join(m.nginxRoot(), "../../x")} {
		if _, err := m.WriteNginxFile(ctx, p, "x;", ""); err == nil {
			t.Errorf("%s yazılamamalı", p)
		}
		if _, err := m.RemoveNginxFile(ctx, p); err == nil {
			t.Errorf("%s silinememeli", p)
		}
	}
	if _, err := m.CreateNginxFile(ctx, "../evil", "", false); err == nil {
		t.Error("dosya adı kaçışı reddedilmeli")
	}
	r, err := m.CreateNginxFile(ctx, "yeni.conf", "server { listen 80; server_name yeni.com; root /x; }\n", true)
	if err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(m.Cfg.NginxEnabledDir, "yeni.conf")
	if _, err := m.SetNginxFileEnabled(ctx, r.Path, false); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(link); err == nil {
		t.Fatal("bağlantı kalkmalıydı")
	}
	if _, err := os.Stat(r.Path); err != nil {
		t.Fatal("dosya kalmalıydı")
	}
	if _, err := m.WriteNginxFile(ctx, r.Path, "server {", r.SHA256); err == nil {
		t.Fatal("bozuk yapılandırma reddedilmeli")
	}
	if _, err := m.WriteNginxFile(ctx, r.Path, "server { }", "eski"); err == nil {
		t.Fatal("eski sürüm üzerine yazma reddedilmeli")
	}
}

func TestExternalAcmeInjection(t *testing.T) {
	m, write, _ := nginxLab(t)
	p := write("conf.d/a.conf", "server {\n  listen 443 ssl;\n  server_name a.example.com;\n  ssl_certificate /x.pem;\n  ssl_certificate_key /y.pem;\n  root /srv/a;\n}\nserver {\n  server_name b.example.com;\n  root /srv/b;\n}\n")
	for _, h := range []string{"a.example.com", "b.example.com"} {
		if _, err := m.prepareExternalAcme(context.Background(), h); err != nil {
			t.Fatal(err)
		}
	}
	b, _ := os.ReadFile(p)
	if strings.Count(string(b), "acme-challenge") != 2 || !strings.Contains(string(b), "server_name a.example.com;\n\n    location ^~") {
		t.Fatalf("%s", b)
	}
	if _, err := parseNginx(string(b)); err != nil {
		t.Fatal(err)
	}
	before := string(b)
	if _, err := m.prepareExternalAcme(context.Background(), "a.example.com"); err != nil {
		t.Fatal(err)
	}
	if b, _ = os.ReadFile(p); string(b) != before {
		t.Fatal("ikinci çağrı dosyayı değiştirmemeli")
	}
}

func TestGuard(t *testing.T) {
	cfg := config.Default()
	m := NewManager(&cfg)
	deny := map[guardOp][]string{
		guardRemove: {"/", "/etc", "/home", "/usr", "/var", "/var/www", "/opt", "/etc/nginx", "/etc/nginx/nginx.conf", "/usr/bin/ls", "/boot/vmlinuz", "/opt/orion", "/opt/orion/current/x", "/etc/orion/agent.json", "/var/backups", "/etc/systemd/system/orion-api.service", "/etc/passwd", "/var/lib/mysql/x", "/root/.ssh/id_rsa", "/proc/1"},
		guardWrite:  {"/etc/shadow", "/etc/passwd", "/etc/sudoers", "/opt/orion/x", "/usr/bin/ls", "/etc/ssh/ssh_host_rsa_key", "/etc/letsencrypt/live/a.com/privkey.pem"},
		guardAttr:   {"/tmp", "/etc", "/srv", "/etc/ssh/sshd_config", "/etc/shadow"},
		guardRead:   {"/etc/shadow", "/etc/shadow-", "/etc/orion/api.env", "/root/.ssh/id_ed25519", "/etc/letsencrypt/archive/a/privkey1.pem", "/etc/ssl/private/x.key"},
		guardCreate: {"/etc/orion/x", "/usr/bin/x", "/proc/x", "/var/lib/mysql/x"},
	}
	for op, list := range deny {
		for _, p := range list {
			if m.guard(p, op) == nil {
				t.Errorf("işlem %d: %s reddedilmeli", op, p)
			}
		}
	}
	allow := map[guardOp][]string{
		guardRemove: {"/home/u/x", "/srv/app", "/opt/app", "/var/www/site", "/etc/nginx/sites-available/x", "/root/notes.txt", "/etc/cron.d/x", "/yedek"},
		guardWrite:  {"/etc/hosts", "/etc/nginx/nginx.conf", "/etc/ssh/sshd_config", "/root/.bashrc", "/usr/local/bin/x"},
		guardRead:   {"/etc/passwd", "/root/.ssh/authorized_keys", "/root/.ssh/id_rsa.pub", "/var/log/syslog"},
		guardCreate: {"/etc/cron.d/x", "/home/x", "/root/.ssh/id_rsa"},
	}
	for op, list := range allow {
		for _, p := range list {
			if err := m.guard(p, op); err != nil {
				t.Errorf("işlem %d: %s kabul edilmeli: %v", op, p, err)
			}
		}
	}
}

// Farklı düzende kurulmuş panel (ör. /opt/orion-panel) aynı korumadan yararlanmalı.
func TestGuardCustomLayout(t *testing.T) {
	cfg := config.Default()
	cfg.InstallDir, cfg.ConfigDir, cfg.DataDir = "/opt/orion-panel", "/etc/orion-panel", "/var/lib/orion-panel"
	cfg.PanelServices = []string{"orion-panel-agent", "orion-panel-api", "orion-panel-web"}
	m := NewManager(&cfg)
	for _, p := range []string{"/etc/orion-panel/api.env", "/etc/orion-panel/secret.key", "/var/lib/orion-panel/uploads/x"} {
		if m.guard(p, guardRead) == nil {
			t.Errorf("%s okunamamalı", p)
		}
	}
	for _, p := range []string{"/opt/orion-panel", "/opt/orion-panel/src/x", "/etc/orion-panel/agent.json", "/etc/systemd/system/orion-panel-agent.service", "/etc/systemd/system/orion-panel-api.service.d"} {
		if m.guard(p, guardRemove) == nil {
			t.Errorf("%s silinememeli", p)
		}
	}
	// Bu düzende /opt/orion ve orion.service başka bir siteye ait olabilir.
	for _, p := range []string{"/opt/orion/app/x", "/etc/systemd/system/orion.service"} {
		if err := m.guard(p, guardWrite); err != nil {
			t.Errorf("%s düzenlenebilmeli: %v", p, err)
		}
	}
	if !cfg.ServiceCritical("orion-panel-api") || cfg.ServiceCritical("orion") {
		t.Error("kritik servis listesi panelServices ile uyuşmuyor")
	}
}
