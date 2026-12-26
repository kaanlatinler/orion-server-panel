package hosting

// Panel dışında (elle) kurulmuş Nginx sitelerini salt okunur olarak listeler.
// Hiçbir dosyayı değiştirmez; yalnızca sites-enabled altındaki, Orion işaretini
// taşımayan yapılandırmaları okur ve sertifika bitiş tarihlerini çözümler.

import (
	"crypto/x509"
	"encoding/pem"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ExternalSite, panelin yönetmediği bir Nginx sitesidir.
type ExternalSite struct {
	// Hostname, server_name içindeki ilk geçerli ad (birincil adres).
	Hostname string   `json:"hostname"`
	Aliases  []string `json:"aliases"`
	// ConfigFile, sites-enabled altındaki dosya adı.
	ConfigFile string `json:"configFile"`
	HTTPS      bool   `json:"https"`
	// Kind: "proxy" (bir uygulamaya yönlendirir), "static" (root ile dosya sunar), "redirect".
	Kind         string     `json:"kind"`
	Upstream     string     `json:"upstream,omitempty"`
	Root         string     `json:"root,omitempty"`
	Port         int        `json:"port,omitempty"`
	Service      string     `json:"service,omitempty"`
	CertNames    []string   `json:"certNames"`
	CertNotAfter *time.Time `json:"certNotAfter,omitempty"`
}

const maxExternalConfBytes = 512 << 10

type nginxServer struct {
	names    []string
	listen   []string
	roots    []string
	proxies  []string
	certs    []string
	redirect bool
}

// ExternalSites, Orion'a ait olmayan etkin Nginx sitelerini döndürür.
func (m *Manager) ExternalSites() ([]ExternalSite, error) {
	entries, err := os.ReadDir(m.Cfg.NginxEnabledDir)
	if err != nil {
		return nil, opErr("Nginx yapılandırma dizini okunamadı: %v", err)
	}
	ports := listeningServices()
	byHost := map[string]*ExternalSite{}
	var order []string
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, ".") || strings.HasSuffix(name, "~") || strings.HasSuffix(name, ".bak") {
			continue
		}
		raw, ok := readConf(filepath.Join(m.Cfg.NginxEnabledDir, name))
		if !ok || strings.HasPrefix(raw, Marker) {
			continue
		}
		servers, upstreams := parseNginxServers(raw)
		for _, s := range servers {
			host := firstHostname(s.names)
			if host == "" {
				continue
			}
			site, exists := byHost[host]
			if !exists {
				site = &ExternalSite{Hostname: host, ConfigFile: name, Aliases: []string{}, CertNames: []string{}}
				byHost[host] = site
				order = append(order, host)
			}
			for _, n := range s.names {
				if n != host && ValidHostname(n) && !contains(site.Aliases, n) {
					site.Aliases = append(site.Aliases, n)
				}
			}
			for _, l := range s.listen {
				if strings.Contains(l, "ssl") || strings.HasPrefix(l, "443") || strings.Contains(l, ":443") {
					site.HTTPS = true
				}
			}
			if len(s.proxies) > 0 && site.Upstream == "" {
				site.Upstream = s.proxies[0]
				site.Kind = "proxy"
				if p := upstreamPort(resolveUpstream(s.proxies[0], upstreams)); p > 0 {
					site.Port = p
					site.Service = ports[p]
				}
			}
			if len(s.roots) > 0 && site.Root == "" && site.Kind != "proxy" {
				site.Root = s.roots[0]
				site.Kind = "static"
			}
			if s.redirect && site.Kind == "" {
				site.Kind = "redirect"
			}
			for _, c := range s.certs {
				if site.CertNotAfter != nil {
					break
				}
				if notAfter, names, ok := readCertFile(c); ok {
					site.CertNotAfter = &notAfter
					site.CertNames = names
				}
			}
		}
	}
	// "www.<ad>" yalnızca yönlendirme yapıyorsa ayrı site değil, ana adın takma adıdır.
	for _, h := range order {
		s := byHost[h]
		if base, ok := byHost[strings.TrimPrefix(h, "www.")]; ok && strings.HasPrefix(h, "www.") && (s.Kind == "" || s.Kind == "redirect") {
			if !contains(base.Aliases, h) {
				base.Aliases = append(base.Aliases, h)
			}
			delete(byHost, h)
		}
	}
	out := make([]ExternalSite, 0, len(byHost))
	for _, h := range order {
		s, ok := byHost[h]
		if !ok {
			continue
		}
		if s.Kind == "" {
			s.Kind = "redirect"
		}
		sort.Strings(s.Aliases)
		out = append(out, *s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Hostname < out[j].Hostname })
	return out, nil
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func readConf(path string) (string, bool) {
	f, err := os.Open(path) // sites-enabled genelde sembolik bağlantıdır; hedef okunur
	if err != nil {
		return "", false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return "", false
	}
	b, err := io.ReadAll(io.LimitReader(f, maxExternalConfBytes))
	if err != nil {
		return "", false
	}
	return string(b), true
}

// firstHostname, server_name listesindeki ilk gerçek alan adını döndürür ("_", joker ve IP hariç).
func firstHostname(names []string) string {
	for _, n := range names {
		if ValidHostname(n) {
			return n
		}
	}
	return ""
}

// parseNginxServers, yapılandırmadaki server bloklarından gerekli direktifleri çıkarır.
// Tam bir Nginx ayrıştırıcısı değildir; yorumları atar, süslü parantez derinliğini izler.
func parseNginxServers(raw string) ([]nginxServer, map[string]string) {
	var lines []string
	for _, l := range strings.Split(raw, "\n") {
		if i := strings.Index(l, "#"); i >= 0 {
			l = l[:i]
		}
		lines = append(lines, l)
	}
	text := strings.Join(lines, "\n")
	// Direktifleri ";" , "{" ve "}" ile ayır.
	var servers []nginxServer
	var cur *nginxServer
	upstreams := map[string]string{}
	curUpstream := ""
	depth, serverDepth := 0, -1
	tok := strings.Builder{}
	flush := func(term byte) {
		stmt := strings.TrimSpace(tok.String())
		tok.Reset()
		fields := strings.Fields(stmt)
		switch term {
		case '{':
			if len(fields) == 2 && fields[0] == "upstream" && cur == nil && curUpstream == "" {
				curUpstream = fields[1]
			}
			if len(fields) == 1 && fields[0] == "server" && cur == nil {
				servers = append(servers, nginxServer{})
				cur = &servers[len(servers)-1]
				serverDepth = depth
			}
			depth++
			return
		case '}':
			depth--
			if curUpstream != "" && cur == nil && depth == 0 {
				curUpstream = ""
			}
			if cur != nil && depth == serverDepth {
				cur = nil
				serverDepth = -1
			}
			return
		}
		if curUpstream != "" && cur == nil && len(fields) >= 2 && fields[0] == "server" {
			if _, seen := upstreams[curUpstream]; !seen {
				upstreams[curUpstream] = "http://" + fields[1]
			}
			return
		}
		if cur == nil || len(fields) == 0 {
			return
		}
		args := fields[1:]
		switch fields[0] {
		case "server_name":
			cur.names = append(cur.names, args...)
		case "listen":
			cur.listen = append(cur.listen, strings.Join(args, " "))
		case "root":
			if len(args) > 0 {
				cur.roots = append(cur.roots, args[0])
			}
		case "proxy_pass":
			if len(args) > 0 {
				cur.proxies = append(cur.proxies, args[0])
			}
		case "ssl_certificate":
			if len(args) > 0 {
				cur.certs = append(cur.certs, args[0])
			}
		case "return":
			if len(args) > 0 && (args[0] == "301" || args[0] == "302" || args[0] == "308") {
				cur.redirect = true
			}
		}
	}
	for i := 0; i < len(text); i++ {
		c := text[i]
		switch c {
		case ';', '{', '}':
			flush(c)
		default:
			tok.WriteByte(c)
		}
	}
	// Not: cur yalnızca bir server bloğu açıkken doludur ve iç içe server açılmaz;
	// bu yüzden append sonrası eski işaretçi kullanılmaz.
	return servers, upstreams
}

// resolveUpstream, "http://ad" biçimindeki hedefi aynı dosyadaki upstream bloğunun ilk sunucusuna çevirir.
func resolveUpstream(target string, upstreams map[string]string) string {
	name := strings.TrimPrefix(strings.TrimPrefix(target, "http://"), "https://")
	if i := strings.IndexAny(name, "/"); i >= 0 {
		name = name[:i]
	}
	if u, ok := upstreams[name]; ok {
		return u
	}
	return target
}

// upstreamPort, "http://127.0.0.1:3101" gibi yerel bir hedeften portu çıkarır.
func upstreamPort(u string) int {
	s := strings.TrimPrefix(strings.TrimPrefix(u, "http://"), "https://")
	if i := strings.IndexAny(s, "/"); i >= 0 {
		s = s[:i]
	}
	host, port := s, ""
	if i := strings.LastIndex(s, ":"); i >= 0 {
		host, port = s[:i], s[i+1:]
	}
	host = strings.Trim(host, "[]")
	if host != "127.0.0.1" && host != "localhost" && host != "::1" && host != "0.0.0.0" {
		return 0
	}
	p, err := strconv.Atoi(port)
	if err != nil || p <= 0 || p > 65535 {
		return 0
	}
	return p
}

// readCertFile, yalnızca /etc altındaki herkese açık sertifika dosyalarını okur
// (özel anahtar okunmaz).
func readCertFile(path string) (time.Time, []string, bool) {
	clean := filepath.Clean(path)
	if !strings.HasPrefix(clean, "/etc/") || !(strings.HasSuffix(clean, ".pem") || strings.HasSuffix(clean, ".crt")) || strings.Contains(filepath.Base(clean), "key") {
		return time.Time{}, nil, false
	}
	f, err := os.Open(clean)
	if err != nil {
		return time.Time{}, nil, false
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 64<<10))
	if err != nil {
		return time.Time{}, nil, false
	}
	block, _ := pem.Decode(raw)
	if block == nil || block.Type != "CERTIFICATE" {
		return time.Time{}, nil, false
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return time.Time{}, nil, false
	}
	names := cert.DNSNames
	if names == nil {
		names = []string{}
	}
	return cert.NotAfter, names, true
}
