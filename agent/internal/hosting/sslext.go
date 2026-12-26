package hosting

// Mevcut sertifikaların keşfi ve panel dışında kurulmuş sitelere SSL ekleme.

import (
	"context"
	"crypto/x509"
	"encoding/pem"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

var certNameRe = regexp.MustCompile(`^[A-Za-z0-9*][A-Za-z0-9.*_-]{0,252}$`)

func validCertName(n string) bool { return certNameRe.MatchString(n) && !strings.Contains(n, "..") }

// CertItem, sunucuda bulunan bir sertifikadır. Özel anahtar hiçbir zaman okunmaz.
type CertItem struct {
	// Name, Certbot sertifika adı; Certbot dışındakilerde boştur.
	Name string `json:"name"`
	Path string `json:"path"`
	// Source: "letsencrypt" veya "custom".
	Source    string    `json:"source"`
	Names     []string  `json:"names"`
	Issuer    string    `json:"issuer"`
	NotBefore time.Time `json:"notBefore"`
	NotAfter  time.Time `json:"notAfter"`
	Staging   bool      `json:"staging"`
	// Renewable: Certbot yenileme tanımı var.
	Renewable bool     `json:"renewable"`
	UsedBy    []string `json:"usedBy"`
	// Panel: panelin kendi adresinin sertifikası.
	Panel bool   `json:"panel"`
	Error string `json:"error,omitempty"`
}

func readCertAny(path string) (*x509.Certificate, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 256<<10))
	if err != nil {
		return nil, err
	}
	for len(raw) > 0 {
		var block *pem.Block
		if block, raw = pem.Decode(raw); block == nil {
			break
		}
		if block.Type == "CERTIFICATE" {
			return x509.ParseCertificate(block.Bytes)
		}
	}
	return nil, opErr("PEM sertifikası değil")
}

func fillCert(c *CertItem) {
	cert, err := readCertAny(c.Path)
	if err != nil {
		if os.IsNotExist(err) {
			c.Error = "sertifika dosyası bulunamadı"
		} else {
			c.Error = "sertifika okunamadı: " + err.Error()
		}
		return
	}
	c.Issuer = strings.TrimSpace(strings.Join(cert.Issuer.Organization, " ") + " " + cert.Issuer.CommonName)
	c.NotBefore, c.NotAfter = cert.NotBefore, cert.NotAfter
	if len(cert.DNSNames) > 0 {
		c.Names = cert.DNSNames
	} else if cert.Subject.CommonName != "" {
		c.Names = []string{cert.Subject.CommonName}
	}
	c.Staging = strings.Contains(strings.ToUpper(c.Issuer), "STAGING") || strings.Contains(c.Issuer, "Fake")
}

// Certificates, Certbot'un yönettiği ve Nginx'in kullandığı tüm sertifikaları listeler.
func (m *Manager) Certificates() ([]CertItem, error) {
	byPath := map[string]*CertItem{}
	live := filepath.Join(m.Cfg.LetsEncryptDir, "live")
	entries, _ := os.ReadDir(live)
	for _, e := range entries {
		p := filepath.Join(live, e.Name(), "fullchain.pem")
		if _, err := os.Stat(p); err != nil || !validCertName(e.Name()) {
			continue
		}
		_, rerr := os.Stat(filepath.Join(m.Cfg.LetsEncryptDir, "renewal", e.Name()+".conf"))
		byPath[p] = &CertItem{Name: e.Name(), Path: p, Source: "letsencrypt", Names: []string{}, UsedBy: []string{}, Renewable: rerr == nil}
	}
	if t, err := m.loadNginx(); err == nil {
		for _, s := range t.servers {
			if !s.file.loaded {
				continue
			}
			host := siteHost(s.names())
			if host == "" {
				host = "_"
			}
			for _, d := range s.flat {
				if d.Name != "ssl_certificate" || len(d.Args) != 1 || strings.Contains(d.Args[0], "$") {
					continue
				}
				p := d.Args[0]
				if !filepath.IsAbs(p) {
					p = filepath.Join(t.root, p)
				}
				p = filepath.Clean(p)
				c, ok := byPath[p]
				if !ok && filepath.Base(p) == "cert.pem" { // aynı sertifikanın zincirsiz hali
					c, ok = byPath[filepath.Join(filepath.Dir(p), "fullchain.pem")]
				}
				if !ok {
					c = &CertItem{Path: p, Source: "custom", Names: []string{}, UsedBy: []string{}}
					byPath[p] = c
				}
				if !contains(c.UsedBy, host) {
					c.UsedBy = append(c.UsedBy, host)
				}
				c.Panel = c.Panel || s.file.panel()
			}
		}
	}
	out := make([]CertItem, 0, len(byPath))
	for _, c := range byPath {
		fillCert(c)
		sort.Strings(c.UsedBy)
		out = append(out, *c)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out, nil
}

// RenewCert, Certbot sertifikasını adıyla yeniler ve Nginx'i yeniden yükler.
func (m *Manager) RenewCert(ctx context.Context, name string, force bool) (CertItem, error) {
	if !validCertName(name) {
		return CertItem{}, opErr("geçersiz sertifika adı: %q", name)
	}
	if _, err := os.Stat(filepath.Join(m.Cfg.LetsEncryptDir, "renewal", name+".conf")); err != nil {
		return CertItem{}, opErr("%s için Certbot yenileme tanımı yok", name)
	}
	args := []string{"renew", "--cert-name", name, "--non-interactive", "--no-random-sleep-on-renew"}
	if force {
		args = append(args, "--force-renewal")
	}
	if err := m.certbot(ctx, args...); err != nil {
		return CertItem{}, err
	}
	m.mu.Lock()
	err := m.testAndReload(ctx)
	m.mu.Unlock()
	if err != nil {
		return CertItem{}, err
	}
	return m.certByName(name)
}

func (m *Manager) certByName(name string) (CertItem, error) {
	list, err := m.Certificates()
	if err != nil {
		return CertItem{}, err
	}
	for _, c := range list {
		if c.Name == name {
			return c, nil
		}
	}
	return CertItem{}, opErr("sertifika bulunamadı: %s", name)
}

// DeleteCert, hiçbir site kullanmıyorsa Certbot sertifikasını siler.
func (m *Manager) DeleteCert(ctx context.Context, name string) error {
	if !validCertName(name) {
		return opErr("geçersiz sertifika adı: %q", name)
	}
	c, err := m.certByName(name)
	if err != nil {
		return err
	}
	if len(c.UsedBy) > 0 {
		return opErr("bu sertifikayı kullanan siteler var (%s); önce sitelerden kaldırın", strings.Join(c.UsedBy, ", "))
	}
	return m.certbot(ctx, "delete", "--cert-name", name, "--non-interactive")
}

// ExternalIssue, mevcut bir siteye SSL ekleme parametreleridir.
type ExternalIssue struct {
	Hostname   string `json:"hostname"`
	Email      string `json:"email"`
	Staging    bool   `json:"staging"`
	ForceHTTPS bool   `json:"forceHttps"`
}

const acmeLocationMark = "/.well-known/acme-challenge/"

func (m *Manager) acmeLocation(ind string) string {
	return "\n" + ind + "location ^~ " + acmeLocationMark + " {\n" + ind + "    root " + m.Cfg.AcmeRoot + ";\n" + ind + "    default_type \"text/plain\";\n" + ind + "    try_files $uri =404;\n" + ind + "}\n"
}

func hasAcme(s *ngxServerRef, acmeRoot string) bool {
	for _, d := range s.flat {
		if d.Name == "location" && len(d.Args) > 0 && strings.HasPrefix(d.Args[len(d.Args)-1], "/.well-known") {
			for _, r := range collectIn(d, "root") {
				if len(r.Args) == 1 && filepath.Clean(r.Args[0]) == acmeRoot {
					return true
				}
			}
		}
	}
	return false
}

func bodyIndent(src string, d *ngxDirective) string {
	if len(d.Block) > 0 {
		if ind := lineIndent(src, d.Block[0].Start); strings.TrimSpace(src[strings.LastIndexByte(src[:d.Block[0].Start], '\n')+1:d.Block[0].Start]) == "" {
			return ind
		}
	}
	return lineIndent(src, d.Start) + "    "
}

// PrepareExternalAcme, sitenin 80 portundaki bloğuna Let's Encrypt doğrulama konumunu ekler.
// Blok yoksa yalnızca doğrulama ve yönlendirme yapan küçük bir blok eklenir.
func (m *Manager) prepareExternalAcme(ctx context.Context, hostname string) (names []string, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := os.MkdirAll(m.Cfg.AcmeRoot, 0o755); err != nil {
		return nil, opErr("ACME dizini oluşturulamadı: %v", err)
	}
	t, err := m.loadNginx()
	if err != nil {
		return nil, err
	}
	site, servers, err := m.serversOf(t, hostname)
	if err != nil {
		return nil, err
	}
	if !site.Enabled {
		return nil, opErr("site etkin değil; önce yayına alın")
	}
	if !ValidHostname(hostname) {
		return nil, opErr("joker alan adı için sertifika DNS doğrulaması gerektirir; panelden oluşturulamaz")
	}
	names = []string{hostname}
	for _, a := range site.Aliases {
		if ValidHostname(a) && len(names) < 10 {
			names = append(names, a)
		}
	}
	covered := map[string]bool{}
	edits := map[string][]ngxEdit{}
	redirects := false // 80 portu blok düzeyinde yönlendiriyor (ör. "return 301 https://…")
	for _, s := range servers {
		if http, _ := s.listens(); http && (len(s.dir.find("return")) > 0 || len(s.dir.find("if")) > 0 || len(s.dir.find("rewrite")) > 0) {
			redirects = true
		}
	}
	for _, s := range servers {
		http, _ := s.listens()
		if http {
			for _, n := range s.names() {
				covered[n] = true
			}
		}
		// Blok düzeyindeki return, location'lardan önce çalışır: böyle bir bloğa konum eklemek işe
		// yaramaz. Let's Encrypt yönlendirmeyi izlediği için konum 443 bloğuna eklenir.
		if (!http && !redirects) || len(s.dir.find("return")) > 0 {
			continue
		}
		if !hasAcme(s, m.Cfg.AcmeRoot) {
			edits[s.file.path] = append(edits[s.file.path], ngxEdit{s.dir.BodyStart, s.dir.BodyStart, m.acmeLocation(bodyIndent(s.file.src, s.dir))})
		}
	}
	var missing []string
	for _, n := range names {
		if !covered[n] {
			missing = append(missing, n)
		}
	}
	if len(missing) > 0 {
		f := servers[0].file
		block := "\n# Let's Encrypt doğrulaması ve HTTPS yönlendirmesi (Orion paneli ekledi)\nserver {\n    listen 80;\n    server_name " + strings.Join(missing, " ") + ";\n" +
			m.acmeLocation("    ") + "\n    location / {\n        return 301 https://$host$request_uri;\n    }\n}\n"
		edits[f.path] = append(edits[f.path], ngxEdit{len(f.src), len(f.src), block})
	}
	if len(edits) == 0 {
		return names, nil
	}
	_, err = m.editByFile(ctx, t, edits, "SSL doğrulama hazırlığı: "+hostname)
	return names, err
}

// PrecheckExternal, doğrulama konumunu hazırlar ve adların bu sunucuya ulaştığını denetler.
func (m *Manager) PrecheckExternal(ctx context.Context, hostname string, expected []string) ([]PrecheckResult, error) {
	names, err := m.prepareExternalAcme(ctx, hostname)
	if err != nil {
		return nil, err
	}
	return m.Precheck(ctx, names, expected)
}

// IssueExternal, mevcut siteye Let's Encrypt sertifikası alır ve yapılandırmasına ekler.
func (m *Manager) IssueExternal(ctx context.Context, p ExternalIssue) (CertItem, error) {
	names, err := m.prepareExternalAcme(ctx, p.Hostname)
	if err != nil {
		return CertItem{}, err
	}
	info, err := m.Issue(ctx, IssueParams{Name: names[0], Names: names, Email: p.Email, Staging: p.Staging})
	if err != nil {
		return CertItem{}, err
	}
	if !info.Exists {
		return CertItem{}, opErr("sertifika oluşturuldu ancak dosyası bulunamadı")
	}
	if _, err := m.AttachCert(ctx, p.Hostname, names[0], p.ForceHTTPS); err != nil {
		return CertItem{}, err
	}
	return m.certByName(names[0])
}

// AttachCert, sertifikayı sitenin yapılandırmasına bağlar.
func (m *Manager) AttachCert(ctx context.Context, hostname, certName string, forceHTTPS bool) (ConfigChange, error) {
	if !validCertName(certName) {
		return ConfigChange{}, opErr("geçersiz sertifika adı: %q", certName)
	}
	dir := filepath.Join(m.Cfg.LetsEncryptDir, "live", certName)
	cert, err := readCertAny(filepath.Join(dir, "fullchain.pem"))
	if err != nil {
		return ConfigChange{}, opErr("sertifika okunamadı: %s", certName)
	}
	if err := cert.VerifyHostname(hostname); err != nil {
		return ConfigChange{}, opErr("%s sertifikası %s adını kapsamıyor", certName, hostname)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	t, err := m.loadNginx()
	if err != nil {
		return ConfigChange{}, err
	}
	_, servers, err := m.serversOf(t, hostname)
	if err != nil {
		return ConfigChange{}, err
	}
	crt, key := filepath.Join(dir, "fullchain.pem"), filepath.Join(dir, "privkey.pem")
	edits := map[string][]ngxEdit{}
	add := func(s *ngxServerRef, e ngxEdit) { edits[s.file.path] = append(edits[s.file.path], e) }
	hasTLS := false
	for _, s := range servers {
		if _, https := s.listens(); !https || cert.VerifyHostname(siteHost(s.names())) != nil {
			continue
		}
		hasTLS = true
		cs, ks := s.dir.find("ssl_certificate"), s.dir.find("ssl_certificate_key")
		if len(cs) == 1 && len(ks) == 1 {
			add(s, ngxEdit{cs[0].ArgsStart, cs[0].ArgsEnd, crt})
			add(s, ngxEdit{ks[0].ArgsStart, ks[0].ArgsEnd, key})
			continue
		}
		if len(cs)+len(ks) > 0 {
			return ConfigChange{}, opErr("bu blokta birden fazla sertifika satırı var; Nginx yapılandırmasını elle düzenleyin")
		}
		ind := bodyIndent(s.file.src, s.dir)
		add(s, ngxEdit{s.dir.BodyStart, s.dir.BodyStart, "\n" + ind + "ssl_certificate " + crt + ";\n" + ind + "ssl_certificate_key " + key + ";"})
	}
	if !hasTLS {
		for _, s := range servers {
			http, _ := s.listens()
			if !http || cert.VerifyHostname(siteHost(s.names())) != nil {
				continue
			}
			ind := bodyIndent(s.file.src, s.dir)
			var b strings.Builder
			b.WriteString("\n" + ind + "# SSL (Orion paneli ekledi)\n")
			if len(s.dir.find("listen")) == 0 {
				b.WriteString(ind + "listen 80;\n")
			}
			b.WriteString(ind + "listen 443 ssl;\n")
			if ipv6Available() && hasIPv6Listen(s.dir) {
				b.WriteString(ind + "listen [::]:443 ssl;\n")
			}
			b.WriteString(ind + "ssl_certificate " + crt + ";\n" + ind + "ssl_certificate_key " + key + ";\n")
			if forceHTTPS {
				b.WriteString(ind + "if ($scheme = http) {\n" + ind + "    return 301 https://$host$request_uri;\n" + ind + "}\n")
			}
			add(s, ngxEdit{s.dir.BodyStart, s.dir.BodyStart, b.String()})
		}
	}
	if len(edits) == 0 {
		return ConfigChange{}, opErr("sertifika eklenecek server bloğu bulunamadı")
	}
	return m.editByFile(ctx, t, edits, "SSL ekleme: "+hostname)
}

func hasIPv6Listen(d *ngxDirective) bool {
	for _, l := range d.find("listen") {
		if len(l.Args) > 0 && strings.HasPrefix(l.Args[0], "[") {
			return true
		}
	}
	return false
}
