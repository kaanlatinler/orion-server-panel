// Package hosting, site dizinleri, Nginx yapılandırması ve SSL sertifikalarını yönetir.
// Kullanıcıdan gelen hiçbir değer doğrudan yapılandırmaya veya komut satırına eklenmez;
// her alan sıkı biçimde doğrulanır ve yapılandırma agent içindeki şablondan üretilir.
package hosting

import (
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

var (
	labelRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
	tldRe   = regexp.MustCompile(`^([a-z]{2,63}|xn--[a-z0-9-]{1,59})$`)
	emailRe = regexp.MustCompile(`^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$`)
	// Yol bileşenleri: yalnızca güvenli karakterler.
	pathSegRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)
)

// ValidHostname, küçük harfli ASCII (punycode) tam alan adını doğrular. En az iki etiket gerekir.
func ValidHostname(h string) bool {
	if len(h) == 0 || len(h) > 253 || strings.ToLower(h) != h {
		return false
	}
	labels := strings.Split(h, ".")
	if len(labels) < 2 {
		return false
	}
	for _, l := range labels {
		if !labelRe.MatchString(l) {
			return false
		}
	}
	return tldRe.MatchString(labels[len(labels)-1])
}

// ValidEmail, Let's Encrypt kayıt e-postasını doğrular.
func ValidEmail(e string) bool { return emailRe.MatchString(e) }

// CleanUnder, p yolunun mutlak, temiz, yalnızca güvenli bileşenlerden oluştuğunu ve base altında olduğunu doğrular.
func CleanUnder(base, p string) error {
	if !filepath.IsAbs(p) {
		return fmt.Errorf("yol mutlak olmalı: %q", p)
	}
	if filepath.Clean(p) != p {
		return fmt.Errorf("yol temiz olmalı (.. veya // içermemeli): %q", p)
	}
	rel, err := filepath.Rel(base, p)
	if err != nil || rel == ".." || strings.HasPrefix(rel, "../") {
		return fmt.Errorf("yol %s dizininin dışında: %q", base, p)
	}
	if rel == "." {
		return nil
	}
	for _, seg := range strings.Split(rel, "/") {
		if !pathSegRe.MatchString(seg) || seg == "." || seg == ".." {
			return fmt.Errorf("yol güvenli olmayan bileşen içeriyor: %q", seg)
		}
	}
	return nil
}

// SiteSpec, bir sitenin (alan adı veya alt alan adı) istenen durumudur.
type SiteSpec struct {
	Name         string   `json:"name"`
	ServerNames  []string `json:"serverNames"`
	RootPath     string   `json:"rootPath"`
	DocumentRoot string   `json:"documentRoot"`
	Enabled      bool     `json:"enabled"`
	SSL          bool     `json:"ssl"`
	ForceHTTPS   bool     `json:"forceHttps"`
	HSTS         bool     `json:"hsts"`
	// Kind: "static" | "php" | "proxy".
	Kind string `json:"kind"`
	// SPA: static sitelerde bilinmeyen yolları index.html'e yönlendirir (React/Vue derlemeleri).
	SPA bool `json:"spa,omitempty"`
	// ProxyPort: "proxy" türünde uygulamanın 127.0.0.1 üzerindeki portu.
	ProxyPort int `json:"proxyPort,omitempty"`
	// MaxBodyMB: istek gövdesi sınırı (yükleme boyutu). 0 = 64.
	MaxBodyMB int `json:"maxBodyMb,omitempty"`
}

// Validate, site tanımını sistem yapılandırmasına göre doğrular.
func (s *SiteSpec) Validate(siteRoots []string) error {
	if !ValidHostname(s.Name) {
		return fmt.Errorf("geçersiz alan adı: %q", s.Name)
	}
	if len(s.ServerNames) == 0 || len(s.ServerNames) > 10 || s.ServerNames[0] != s.Name {
		return errors.New("serverNames ilk eleman olarak site adını içermeli (en fazla 10)")
	}
	seen := map[string]bool{}
	for _, n := range s.ServerNames {
		if !ValidHostname(n) || seen[n] {
			return fmt.Errorf("geçersiz veya tekrarlanan sunucu adı: %q", n)
		}
		seen[n] = true
	}
	if s.Kind == "" {
		s.Kind = "static"
	}
	switch s.Kind {
	case "static", "php":
		if s.ProxyPort != 0 {
			return errors.New("proxyPort yalnızca proxy türünde kullanılabilir")
		}
	case "proxy":
		if s.ProxyPort < 1024 || s.ProxyPort > 65535 {
			return errors.New("proxyPort 1024-65535 arasında olmalı")
		}
		if s.SPA {
			return errors.New("spa yalnızca static türünde kullanılabilir")
		}
	default:
		return fmt.Errorf("desteklenmeyen site türü: %q", s.Kind)
	}
	if s.Kind == "php" && s.SPA {
		return errors.New("spa yalnızca static türünde kullanılabilir")
	}
	if s.MaxBodyMB == 0 {
		s.MaxBodyMB = 64
	}
	if s.MaxBodyMB < 1 || s.MaxBodyMB > 4096 {
		return errors.New("maxBodyMb 1-4096 arasında olmalı")
	}
	if _, err := RootFor(siteRoots, s.Name, s.RootPath); err != nil {
		return err
	}
	if err := CleanUnder(s.RootPath, s.DocumentRoot); err != nil {
		return fmt.Errorf("document root: %w", err)
	}
	if s.DocumentRoot == filepath.Join(s.RootPath, "logs") || strings.HasPrefix(s.DocumentRoot, filepath.Join(s.RootPath, "logs")+"/") {
		return errors.New("document root logs dizini olamaz")
	}
	if s.HSTS && !s.SSL {
		return errors.New("HSTS yalnızca SSL etkinken kullanılabilir")
	}
	return nil
}

// RootFor, rootPath değerinin izinli site köklerinden birinin altında <ad> klasörü olduğunu doğrular.
func RootFor(siteRoots []string, name, rootPath string) (string, error) {
	for _, r := range siteRoots {
		if rootPath == filepath.Join(r, name) {
			return r, nil
		}
	}
	return "", fmt.Errorf("site kök dizini izinli değil: %q (beklenen: <siteRoot>/%s)", rootPath, name)
}
