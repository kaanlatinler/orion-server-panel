package hosting

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const certbotTimeout = 4 * time.Minute

// CertInfo, bir sertifikanın özetidir.
type CertInfo struct {
	Exists    bool      `json:"exists"`
	Names     []string  `json:"names"`
	Issuer    string    `json:"issuer"`
	NotBefore time.Time `json:"notBefore"`
	NotAfter  time.Time `json:"notAfter"`
	Staging   bool      `json:"staging"`
}

// CertInfo, /etc/letsencrypt/live/<name>/fullchain.pem dosyasını okur.
func (m *Manager) CertInfo(name string) (CertInfo, error) {
	if !ValidHostname(name) {
		return CertInfo{}, opErr("geçersiz alan adı: %q", name)
	}
	raw, err := os.ReadFile(filepath.Join(m.Cfg.LetsEncryptDir, "live", name, "fullchain.pem"))
	if os.IsNotExist(err) {
		return CertInfo{Exists: false, Names: []string{}}, nil
	}
	if err != nil {
		return CertInfo{}, opErr("sertifika okunamadı: %v", err)
	}
	block, _ := pem.Decode(raw)
	if block == nil {
		return CertInfo{}, opErr("sertifika dosyası bozuk")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return CertInfo{}, opErr("sertifika çözümlenemedi: %v", err)
	}
	issuer := cert.Issuer.CommonName
	if len(cert.Issuer.Organization) > 0 {
		issuer = cert.Issuer.Organization[0] + " " + issuer
	}
	return CertInfo{
		Exists:    true,
		Names:     cert.DNSNames,
		Issuer:    strings.TrimSpace(issuer),
		NotBefore: cert.NotBefore,
		NotAfter:  cert.NotAfter,
		Staging:   strings.Contains(strings.ToUpper(issuer), "STAGING") || strings.Contains(issuer, "Fake"),
	}, nil
}

// PrecheckResult, bir ad için DNS ve HTTP doğrulama sonucudur.
type PrecheckResult struct {
	Name      string   `json:"name"`
	DNSIPs    []string `json:"dnsIps"`
	DNSOk     bool     `json:"dnsOk"`
	DNSError  string   `json:"dnsError,omitempty"`
	HTTPOk    bool     `json:"httpOk"`
	HTTPError string   `json:"httpError,omitempty"`
}

// Precheck, Let's Encrypt doğrulamasından önce DNS kayıtlarının bu sunucuyu gösterdiğini ve
// HTTP-01 doğrulama dosyasına 80 numaralı porttan erişilebildiğini kontrol eder.
func (m *Manager) Precheck(ctx context.Context, names, expectedIPs []string) ([]PrecheckResult, error) {
	if len(names) == 0 || len(names) > 10 {
		return nil, opErr("1-10 alan adı gerekli")
	}
	for _, n := range names {
		if !ValidHostname(n) {
			return nil, opErr("geçersiz alan adı: %q", n)
		}
	}
	for _, ip := range expectedIPs {
		if net.ParseIP(ip) == nil {
			return nil, opErr("geçersiz IP: %q", ip)
		}
	}

	token := randomHex(16)
	dir := filepath.Join(m.Cfg.AcmeRoot, ".well-known", "acme-challenge")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, opErr("doğrulama dizini oluşturulamadı: %v", err)
	}
	file := filepath.Join(dir, "orion-check-"+token)
	if err := os.WriteFile(file, []byte(token), 0o644); err != nil {
		return nil, opErr("doğrulama dosyası yazılamadı: %v", err)
	}
	defer os.Remove(file)

	results := make([]PrecheckResult, len(names))
	var wg sync.WaitGroup
	for i, n := range names {
		wg.Add(1)
		go func() {
			defer wg.Done()
			results[i] = m.checkOne(ctx, n, expectedIPs, "/.well-known/acme-challenge/orion-check-"+token, token)
		}()
	}
	wg.Wait()
	return results, nil
}

func (m *Manager) checkOne(ctx context.Context, name string, expected []string, path, token string) PrecheckResult {
	r := PrecheckResult{Name: name, DNSIPs: []string{}}
	ips, err := m.resolve(ctx, name)
	if err != nil {
		r.DNSError = "DNS kaydı bulunamadı veya sorgulanamadı: " + err.Error()
	} else {
		r.DNSIPs = ips
		for _, ip := range ips {
			if slices.Contains(expected, ip) {
				r.DNSOk = true
			}
		}
		if !r.DNSOk {
			r.DNSError = fmt.Sprintf("DNS kaydı bu sunucuyu göstermiyor (bulunan: %s, beklenen: %s)", strings.Join(ips, ", "), strings.Join(expected, ", "))
		}
	}

	// Nginx reload eşzamansızdır; yeni yapılandırmanın devreye girmesi için kısa yeniden denemeler.
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return r
			case <-time.After(time.Second):
			}
		}
		r.HTTPOk, r.HTTPError = httpCheck(ctx, name, path, token)
		if r.HTTPOk {
			break
		}
	}
	return r
}

// httpCheck, Let's Encrypt'in HTTP-01 davranışını izler: yönlendirmeler (yalnızca 80 ve 443'e, en çok
// 10 adım) takip edilir ve bu aşamada sertifika geçerliliğine bakılmaz.
func httpCheck(ctx context.Context, name, path, token string) (bool, string) {
	client := &http.Client{
		Timeout: 8 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig:   &tls.Config{InsecureSkipVerify: true}, // yalnızca rastgele doğrulama dosyası okunur
			DisableKeepAlives: true,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			port := req.URL.Port()
			if len(via) >= 10 || (req.URL.Scheme != "http" && req.URL.Scheme != "https") || (port != "" && port != "80" && port != "443") {
				return http.ErrUseLastResponse
			}
			return nil
		},
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+name+path, nil)
	req.Header.Set("User-Agent", "Orion-Agent-Precheck")
	res, err := client.Do(req)
	if err != nil {
		return false, "80 numaralı porttan erişilemedi: " + err.Error()
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 256))
	switch {
	case res.StatusCode != http.StatusOK:
		return false, fmt.Sprintf("doğrulama dosyası beklenen yanıtı vermedi (HTTP %d). Alan adı başka bir sunucuya gidiyor olabilir.", res.StatusCode)
	case strings.TrimSpace(string(body)) != token:
		return false, "doğrulama dosyasının içeriği eşleşmedi; istek başka bir sunucuya ulaşıyor."
	}
	return true, ""
}

func (m *Manager) resolve(ctx context.Context, name string) ([]string, error) {
	var lastErr error
	for _, server := range append(slices.Clone(m.Cfg.DNSResolvers), "") {
		resolver := net.DefaultResolver
		if server != "" {
			srv := server
			resolver = &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
				d := net.Dialer{Timeout: 3 * time.Second}
				return d.DialContext(ctx, network, srv)
			}}
		}
		cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		addrs, err := resolver.LookupIPAddr(cctx, name)
		cancel()
		if err == nil {
			out := make([]string, 0, len(addrs))
			for _, a := range addrs {
				out = append(out, a.IP.String())
			}
			return out, nil
		}
		lastErr = err
	}
	return nil, lastErr
}

// IssueParams, sertifika oluşturma parametreleridir.
type IssueParams struct {
	Name    string   `json:"name"`
	Names   []string `json:"names"`
	Email   string   `json:"email"`
	Staging bool     `json:"staging"`
	Force   bool     `json:"force"`
}

// Issue, Certbot (webroot) ile sertifika oluşturur veya ad listesini genişletir.
func (m *Manager) Issue(ctx context.Context, p IssueParams) (CertInfo, error) {
	if !ValidHostname(p.Name) || len(p.Names) == 0 || len(p.Names) > 10 || p.Names[0] != p.Name {
		return CertInfo{}, opErr("geçersiz ad listesi")
	}
	for _, n := range p.Names {
		if !ValidHostname(n) {
			return CertInfo{}, opErr("geçersiz alan adı: %q", n)
		}
	}
	if !ValidEmail(p.Email) {
		return CertInfo{}, opErr("geçerli bir e-posta adresi gerekli (Let's Encrypt bildirimleri için)")
	}
	if err := os.MkdirAll(m.Cfg.AcmeRoot, 0o755); err != nil {
		return CertInfo{}, opErr("ACME dizini oluşturulamadı: %v", err)
	}
	args := []string{
		"certonly", "--webroot", "-w", m.Cfg.AcmeRoot,
		"--cert-name", p.Name,
		"--non-interactive", "--agree-tos", "--email", p.Email,
		"--keep-until-expiring", "--expand",
		"--deploy-hook", "systemctl reload nginx || nginx -s reload",
	}
	for _, n := range p.Names {
		args = append(args, "-d", n)
	}
	if p.Staging {
		args = append(args, "--test-cert")
	}
	if p.Force {
		args = append(args, "--force-renewal")
	}
	if err := m.certbot(ctx, args...); err != nil {
		return CertInfo{}, err
	}
	return m.CertInfo(p.Name)
}

// Renew, sertifikayı yeniler (force değilse yalnızca süresi yaklaştıysa).
func (m *Manager) Renew(ctx context.Context, name string, force bool) (CertInfo, error) {
	if !ValidHostname(name) {
		return CertInfo{}, opErr("geçersiz alan adı: %q", name)
	}
	args := []string{"renew", "--cert-name", name, "--non-interactive", "--no-random-sleep-on-renew"}
	if force {
		args = append(args, "--force-renewal")
	}
	if err := m.certbot(ctx, args...); err != nil {
		return CertInfo{}, err
	}
	return m.CertInfo(name)
}

// Delete, sertifikayı Certbot'tan siler.
func (m *Manager) Delete(ctx context.Context, name string) error {
	if !ValidHostname(name) {
		return opErr("geçersiz alan adı: %q", name)
	}
	if _, err := os.Stat(filepath.Join(m.Cfg.LetsEncryptDir, "renewal", name+".conf")); os.IsNotExist(err) {
		return nil // zaten yok
	}
	return m.certbot(ctx, "delete", "--cert-name", name, "--non-interactive")
}

func (m *Manager) certbot(ctx context.Context, args ...string) error {
	res, err := m.Run(ctx, certbotTimeout, "certbot", args...)
	if err != nil {
		return opErr("Certbot çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		out := res.Stderr + "\n" + res.Stdout
		return opErr("%s\n\nCertbot çıktısı:\n%s", FriendlyCertbotError(out), tail(out, 15))
	}
	return nil
}

// FriendlyCertbotError, yaygın Certbot hatalarını anlaşılır Türkçe mesaja çevirir.
func FriendlyCertbotError(out string) string {
	o := strings.ToLower(out)
	switch {
	case strings.Contains(o, "too many certificates") || strings.Contains(o, "ratelimited") || strings.Contains(o, "rate limit"):
		return "Let's Encrypt istek limiti aşıldı. Bir süre bekleyin veya deneme için test (staging) modunu kullanın."
	case strings.Contains(o, "nxdomain") || strings.Contains(o, "dns problem"):
		return "DNS sorunu: alan adının A/AAAA kaydı bulunamadı. DNS kayıtlarını kontrol edin; yeni kayıtların yayılması birkaç saat sürebilir."
	case strings.Contains(o, "timeout during connect") || strings.Contains(o, "connection refused") || strings.Contains(o, "likely firewall problem"):
		return "Let's Encrypt sunucunuza 80 numaralı porttan bağlanamadı. Güvenlik duvarında (UFW / sağlayıcı paneli) 80 portunun açık olduğundan emin olun."
	case strings.Contains(o, "unauthorized") || strings.Contains(o, "invalid response"):
		return "Doğrulama başarısız: alan adı bu sunucuya yönlenmiyor veya doğrulama dosyasına erişilemiyor. DNS kaydının bu sunucunun IP adresini gösterdiğini kontrol edin."
	case strings.Contains(o, "caa record"):
		return "Alan adının CAA DNS kaydı Let's Encrypt'in sertifika vermesine izin vermiyor."
	case strings.Contains(o, "another instance of certbot"):
		return "Başka bir Certbot işlemi çalışıyor. Birkaç dakika sonra tekrar deneyin."
	default:
		return "Sertifika işlemi başarısız oldu."
	}
}

func tail(s string, n int) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
