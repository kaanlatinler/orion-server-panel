package hosting

import (
	"os"
	"path/filepath"
	"testing"

	"orion/agent/internal/config"
)

func TestExternalSites(t *testing.T) {
	dir := t.TempDir()
	write := func(name, body string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("qrmenu", `# elle kuruldu
server {
    listen 80; server_name qrmenu.example.com;
    location / { return 301 https://$host$request_uri; }
}
server {
    listen 443 ssl http2; # yorum { }
    server_name qrmenu.example.com www.qrmenu.example.com;
    ssl_certificate /etc/letsencrypt/live/qrmenu.example.com/fullchain.pem;
    location / { proxy_pass http://127.0.0.1:3104; }
}`)
	write("main", `upstream app_main { server 127.0.0.1:3000; keepalive 8; }
server { listen 443 ssl; server_name www.main.example.com; return 301 https://main.example.com$request_uri; }
server { listen 443 ssl; server_name main.example.com; location / { proxy_pass http://app_main; } }`)
	write("static", "server { listen 80; server_name static.example.com; root /var/www/static/html; }")
	write("default", "server { listen 80 default_server; server_name _; root /var/www/html; }")
	write("orion-managed", Marker+"\nserver { listen 80; server_name managed.example.com; root /x; }")

	cfg := config.Default()
	cfg.NginxAvailableDir = filepath.Join(t.TempDir(), "sites-available") // testin çalıştığı makinenin /etc/nginx dizini okunmasın
	cfg.NginxEnabledDir = dir
	m := NewManager(&cfg)
	sites, err := m.ExternalSites()
	if err != nil {
		t.Fatal(err)
	}
	if len(sites) != 3 {
		t.Fatalf("3 site bekleniyordu, %d geldi: %+v", len(sites), sites)
	}
	mainSite := sites[0]
	if mainSite.Hostname != "main.example.com" || mainSite.Port != 3000 || len(mainSite.Aliases) != 1 || mainSite.Aliases[0] != "www.main.example.com" {
		t.Fatalf("beklenmeyen main sonucu: %+v", mainSite)
	}
	q := sites[1]
	if q.Hostname != "qrmenu.example.com" || q.Kind != "proxy" || q.Port != 3104 || !q.HTTPS || len(q.Aliases) != 1 || q.Aliases[0] != "www.qrmenu.example.com" {
		t.Fatalf("beklenmeyen qrmenu sonucu: %+v", q)
	}
	s := sites[2]
	if s.Hostname != "static.example.com" || s.Kind != "static" || s.Root != "/var/www/static/html" || s.HTTPS {
		t.Fatalf("beklenmeyen static sonucu: %+v", s)
	}
}

func TestUpstreamPort(t *testing.T) {
	cases := map[string]int{"http://127.0.0.1:3101": 3101, "http://localhost:80/x": 80, "http://10.0.0.5:3000": 0, "http://unix:/run/a.sock": 0, "http://[::1]:4000": 4000}
	for in, want := range cases {
		if got := upstreamPort(in); got != want {
			t.Errorf("%s: %d bekleniyordu, %d geldi", in, want, got)
		}
	}
}
