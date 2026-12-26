package hosting

// Sunucuda panel dışında kurulmuş Nginx sitelerinin keşfi. nginx.conf'tan başlayıp tüm
// "include" satırları izlenir (sites-enabled, conf.d ve özel dizinler); böylece Nginx'in
// gerçekten yüklediği yapılandırma okunur. Ayrıca etkin olmayan sites-available dosyaları da listelenir.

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

	"golang.org/x/net/publicsuffix"
)

// ExternalSite, panelin oluşturmadığı bir Nginx sitesidir.
type ExternalSite struct {
	// Hostname, server_name içindeki ilk geçerli ad (birincil adres).
	Hostname string   `json:"hostname"`
	Aliases  []string `json:"aliases"`
	// Domain, kayıtlı alan adıdır (ör. "shop.ornek.com.tr" -> "ornek.com.tr"); Subdomain, Hostname'in alt alan adı olup olmadığı.
	Domain    string `json:"domain"`
	Subdomain bool   `json:"subdomain"`
	// ConfigFile, yapılandırma dosyasının adı; ConfigPaths, sitenin geçtiği tüm dosyaların gerçek yolları.
	ConfigFile  string   `json:"configFile"`
	ConfigPaths []string `json:"configPaths"`
	Enabled     bool     `json:"enabled"`
	// Panel: panelin kendi arayüzünü yayınlayan site (korunur).
	Panel bool `json:"panel"`
	HTTPS bool `json:"https"`
	// Kind: "proxy" (bir uygulamaya yönlendirir), "php", "static" (root ile dosya sunar), "redirect".
	Kind       string `json:"kind"`
	Upstream   string `json:"upstream,omitempty"`
	Root       string `json:"root,omitempty"`
	RootExists bool   `json:"rootExists"`
	Port       int    `json:"port,omitempty"`
	Service    string `json:"service,omitempty"`
	// AppDir: porttaki uygulamanın çalışma dizini.
	AppDir       string     `json:"appDir,omitempty"`
	ForceHTTPS   bool       `json:"forceHttps"`
	CertPath     string     `json:"certPath,omitempty"`
	CertNames    []string   `json:"certNames"`
	CertNotAfter *time.Time `json:"certNotAfter,omitempty"`
}

const maxExternalConfBytes = 2 << 20

// PanelMarkerPrefix, install.sh'nin panelin kendi Nginx dosyasına yazdığı ilk satırdır.
const PanelMarkerPrefix = "# Orion Server Panel —"

// ngxFile, yüklenen bir yapılandırma dosyasıdır.
type ngxFile struct {
	path    string // sembolik bağlantısı çözülmüş gerçek yol
	src     string
	dirs    []*ngxDirective
	err     error
	loaded  bool // Nginx tarafından yükleniyor
	servers []*ngxServerRef
	context string // yüklendiği bağlam: main, http, server, location, stream...
}

func (f *ngxFile) managed() bool { return strings.HasPrefix(f.src, Marker) }
func (f *ngxFile) panel() bool   { return strings.HasPrefix(f.src, PanelMarkerPrefix) }

// ngxServerRef, bir server bloğu ve (include'lar dahil) içindeki tüm direktiflerdir.
type ngxServerRef struct {
	file *ngxFile
	dir  *ngxDirective
	flat []*ngxDirective
}

func (s *ngxServerRef) names() []string {
	var out []string
	for _, d := range s.flat {
		if d.Name == "server_name" {
			for _, a := range d.Args {
				out = append(out, strings.ToLower(a))
			}
		}
	}
	return out
}

func (s *ngxServerRef) listens() (http, https bool) {
	any := false
	for _, d := range s.dir.find("listen") {
		any = true
		if len(d.Args) == 0 {
			continue
		}
		if contains(d.Args[1:], "ssl") || contains(d.Args[1:], "quic") {
			https = true
		} else if strings.HasPrefix(d.Args[0], "unix:") {
			continue
		} else {
			http = true
		}
	}
	return http || !any, https
}

// ngxTree, okunmuş yapılandırmanın tamamıdır.
type ngxTree struct {
	root      string // /etc/nginx
	files     map[string]*ngxFile
	order     []string
	servers   []*ngxServerRef
	upstreams map[string]string
}

func (m *Manager) nginxRoot() string { return filepath.Dir(m.Cfg.NginxAvailableDir) }

const maxNginxFiles = 2000

func (m *Manager) loadNginx() (*ngxTree, error) {
	t := &ngxTree{root: m.nginxRoot(), files: map[string]*ngxFile{}, upstreams: map[string]string{}}
	mainConf := filepath.Join(t.root, "nginx.conf")
	if _, err := os.Stat(mainConf); err == nil {
		t.include(mainConf, "main", true, 0, nil)
	} else {
		entries, err := os.ReadDir(m.Cfg.NginxEnabledDir)
		if err != nil {
			return nil, opErr("Nginx yapılandırması bulunamadı (%s). Nginx kurulu mu?", mainConf)
		}
		for _, e := range entries {
			t.include(filepath.Join(m.Cfg.NginxEnabledDir, e.Name()), "http", true, 0, nil)
		}
	}
	// Etkin olmayan siteler.
	for _, dir := range []string{m.Cfg.NginxAvailableDir, filepath.Join(t.root, "conf.d")} {
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			if !e.IsDir() && !skipConfName(e.Name()) {
				t.include(filepath.Join(dir, e.Name()), "http", false, 0, nil)
			}
		}
	}
	return t, nil
}

func skipConfName(name string) bool {
	return strings.HasPrefix(name, ".") || strings.HasSuffix(name, "~") || strings.HasSuffix(name, ".bak") || strings.Contains(name, ".orion-tmp-")
}

// include, bir dosyayı (veya deseni) verilen bağlamda yükler; server ise direktifleri s.flat'e ekler.
func (t *ngxTree) include(pattern, context string, loaded bool, depth int, s *ngxServerRef) {
	if depth > 16 {
		return
	}
	if !filepath.IsAbs(pattern) {
		pattern = filepath.Join(t.root, pattern)
	}
	paths := []string{pattern}
	if strings.ContainsAny(pattern, "*?[") {
		paths, _ = filepath.Glob(pattern)
	}
	for _, p := range paths {
		real, err := filepath.EvalSymlinks(p)
		if err != nil {
			continue
		}
		f, seen := t.files[real]
		if !seen {
			if len(t.files) >= maxNginxFiles {
				return
			}
			src, ok := readConf(real)
			if !ok {
				continue
			}
			f = &ngxFile{path: real, src: src, loaded: loaded, context: context}
			f.dirs, f.err = parseNginx(src)
			t.files[real] = f
			t.order = append(t.order, real)
		} else if s == nil {
			continue // http düzeyinde aynı dosya iki kez işlenmez
		}
		t.walk(f, f.dirs, context, loaded, depth, s)
	}
}

func (t *ngxTree) walk(f *ngxFile, dirs []*ngxDirective, context string, loaded bool, depth int, s *ngxServerRef) {
	for _, d := range dirs {
		if s != nil {
			s.flat = append(s.flat, d)
		}
		switch {
		case d.Name == "include" && len(d.Args) == 1:
			t.include(d.Args[0], context, loaded, depth+1, s)
		case !d.isBlock():
		case d.Name == "server" && context == "http" && s == nil:
			ref := &ngxServerRef{file: f, dir: d}
			f.servers = append(f.servers, ref)
			t.servers = append(t.servers, ref)
			t.walk(f, d.Block, "server", loaded, depth, ref)
		case d.Name == "upstream" && context == "http" && len(d.Args) == 1:
			for _, u := range d.find("server") {
				if _, dup := t.upstreams[d.Args[0]]; !dup && len(u.Args) > 0 {
					t.upstreams[d.Args[0]] = "http://" + u.Args[0]
				}
			}
		case context == "main":
			t.walk(f, d.Block, d.Name, loaded, depth, nil)
		default:
			next := context
			if s != nil {
				next = "location"
			}
			t.walk(f, d.Block, next, loaded, depth, s)
		}
	}
}

func domainOf(host string) (string, bool) {
	h := strings.TrimPrefix(host, "*.")
	d, err := publicsuffix.EffectiveTLDPlusOne(h)
	if err != nil {
		return h, false
	}
	return d, h != d && h != "www."+d
}

// siteHost, server_name listesindeki ilk gerçek alan adını döndürür (joker ad yalnızca başka ad yoksa).
func siteHost(names []string) string {
	for _, n := range names {
		if ValidHostname(n) {
			return n
		}
	}
	for _, n := range names {
		if strings.HasPrefix(n, "*.") && ValidHostname(n[2:]) {
			return n
		}
	}
	return ""
}

// ExternalSites, Orion'un oluşturmadığı Nginx sitelerini döndürür.
func (m *Manager) ExternalSites() ([]ExternalSite, error) {
	t, err := m.loadNginx()
	if err != nil {
		return nil, err
	}
	return m.externalFrom(t), nil
}

func (m *Manager) externalFrom(t *ngxTree) []ExternalSite {
	ports := listeningServicesCached()
	byHost := map[string]*ExternalSite{}
	var order []string
	for _, enabledPass := range []bool{true, false} {
		for _, s := range t.servers {
			if s.file.loaded != enabledPass || s.file.managed() {
				continue
			}
			names := s.names()
			host := siteHost(names)
			if host == "" {
				continue
			}
			site, exists := byHost[host]
			if exists && site.Enabled && !s.file.loaded {
				continue // aynı ad etkin bir dosyada zaten var; eski kopya siteyi etkilemez
			}
			if !exists {
				site = &ExternalSite{Hostname: host, ConfigFile: filepath.Base(s.file.path), Aliases: []string{}, CertNames: []string{}, ConfigPaths: []string{}, Enabled: s.file.loaded}
				site.Domain, site.Subdomain = domainOf(host)
				byHost[host] = site
				order = append(order, host)
			}
			if !contains(site.ConfigPaths, s.file.path) {
				site.ConfigPaths = append(site.ConfigPaths, s.file.path)
			}
			site.Panel = site.Panel || s.file.panel()
			m.fillSite(site, s, names, t, ports)
		}
	}
	// "www.<ad>" yalnızca yönlendirme yapıyorsa ayrı site değil, ana adın takma adıdır.
	for _, h := range order {
		s := byHost[h]
		if base, ok := byHost[strings.TrimPrefix(h, "www.")]; ok && strings.HasPrefix(h, "www.") && (s.Kind == "" || s.Kind == "redirect") {
			if !contains(base.Aliases, h) {
				base.Aliases = append(base.Aliases, h)
			}
			for _, p := range s.ConfigPaths {
				if !contains(base.ConfigPaths, p) {
					base.ConfigPaths = append(base.ConfigPaths, p)
				}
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
		if s.Root != "" {
			st, err := os.Stat(s.Root)
			s.RootExists = err == nil && st.IsDir()
		}
		sort.Strings(s.Aliases)
		out = append(out, *s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Hostname < out[j].Hostname })
	return out
}

func (m *Manager) fillSite(site *ExternalSite, s *ngxServerRef, names []string, t *ngxTree, ports map[int]portOwner) {
	for _, n := range names {
		if n != site.Hostname && (ValidHostname(n) || strings.HasPrefix(n, "*.")) && !contains(site.Aliases, n) {
			site.Aliases = append(site.Aliases, n)
		}
	}
	_, https := s.listens()
	site.HTTPS = site.HTTPS || https
	php, redirect := false, false
	for _, d := range s.flat {
		if len(d.Args) == 0 {
			continue
		}
		switch d.Name {
		case "root":
			if site.Root == "" && filepath.IsAbs(d.Args[0]) && !strings.Contains(d.Args[0], "$") && filepath.Clean(d.Args[0]) != m.Cfg.AcmeRoot {
				site.Root = filepath.Clean(d.Args[0])
			}
		case "fastcgi_pass":
			php = true
		case "proxy_pass":
			if site.Upstream == "" {
				site.Upstream = d.Args[0]
				if p := upstreamPort(resolveUpstream(d.Args[0], t.upstreams)); p > 0 {
					site.Port, site.Service = p, ports[p].Service
					if d := ports[p].Dir; d != "" && d != "/" {
						site.AppDir = d
					}
					if site.Service == "orion-web" || site.Service == "orion-api" {
						site.Panel = true
					}
				}
			}
		case "return", "rewrite":
			target := d.Args[len(d.Args)-1]
			if d.Name == "rewrite" && len(d.Args) > 1 {
				target = d.Args[1]
			}
			if strings.HasPrefix(target, "https://") || strings.HasPrefix(target, "http://") || strings.HasPrefix(target, "$scheme") {
				redirect = true
				if !https && strings.HasPrefix(target, "https://") {
					site.ForceHTTPS = true
				}
			}
		case "ssl_certificate":
			if site.CertPath == "" {
				site.CertPath = d.Args[0]
				if notAfter, names, ok := readCertFile(d.Args[0]); ok {
					site.CertNotAfter, site.CertNames = &notAfter, names
				}
			}
		}
	}
	switch {
	case site.Upstream != "" && site.Kind != "php":
		site.Kind = "proxy"
	case php:
		site.Kind = "php"
	case site.Root != "" && (site.Kind == "" || site.Kind == "redirect"):
		site.Kind = "static"
	case redirect && site.Kind == "":
		site.Kind = "redirect"
	}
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
