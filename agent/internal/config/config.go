// Package config, Orion Agent yapılandırmasını yükler ve doğrular.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Config, /etc/orion/agent.json dosyasının içeriğidir.
type Config struct {
	// Listen: "unix:///run/orion/agent.sock" (production) veya "tcp://127.0.0.1:7070" (yalnızca dev).
	Listen string `json:"listen"`
	// SocketGroup: socket dosyasının grubu (API sürecinin grubu).
	SocketGroup string `json:"socketGroup"`
	// AllowedUsers: Unix socket'e bağlanmasına izin verilen kullanıcılar (SO_PEERCRED ile denetlenir).
	AllowedUsers []string `json:"allowedUsers"`
	// TokenFile: paylaşılan gizli anahtar dosyası.
	TokenFile string `json:"tokenFile"`
	// Services: yönetilmesine izin verilen systemd servisleri (".service" eki olmadan).
	Services []string `json:"services"`
	// CriticalServices: panelin erişimi için gerekli servisler. Panelden durdurulamaz,
	// yalnızca (yapılandırma testi geçerse) yeniden başlatılabilir.
	CriticalServices []string `json:"criticalServices"`
	// ServicePatterns: ek servis adı desenleri (ör. "^php[0-9]\\.[0-9]-fpm$").
	ServicePatterns []string `json:"servicePatterns"`
	// DiskPath: özet disk kullanımı için bağlama noktası.
	DiskPath string `json:"diskPath"`
	// AllowReboot: sunucu yeniden başlatma işlemine izin verilsin mi.
	AllowReboot bool `json:"allowReboot"`
	// Dev: geliştirme modu (TCP dinleme izni, yeniden başlatma devre dışı).
	Dev bool `json:"dev"`

	// Panelin kurulu olduğu yerler. Farklı bir düzende (ör. /opt/orion-panel) kurulmuş panelde
	// doldurulur; dosya yöneticisi buraları korur ve ConfigDir içeriğini hiçbir zaman göstermez.
	InstallDir string `json:"installDir"`
	ConfigDir  string `json:"configDir"`
	DataDir    string `json:"dataDir"`
	// PanelServices: panelin kendi systemd servisleri (".service" eki olmadan).
	PanelServices []string `json:"panelServices"`

	// Hosting yolları (Faz 2).
	SiteRoots         []string `json:"siteRoots"`
	SiteUser          string   `json:"siteUser"`
	NginxAvailableDir string   `json:"nginxAvailableDir"`
	NginxEnabledDir   string   `json:"nginxEnabledDir"`
	AcmeRoot          string   `json:"acmeRoot"`
	LetsEncryptDir    string   `json:"letsEncryptDir"`
	TrashDir          string   `json:"trashDir"`
	// BackupDir: yedeklerin tutulduğu, yalnızca root'un erişebildiği dizin.
	BackupDir    string   `json:"backupDir"`
	DNSResolvers []string `json:"dnsResolvers"`

	// Web sitesi yayınlama (Faz 3).
	// UploadDir: API'nin yüklenen dosyaları geçici olarak bıraktığı dizin (agent yalnızca buradan okur).
	UploadDir string `json:"uploadDir"`
	// RuntimesDir: panelin kurduğu Node.js sürümleri (<dir>/node/<major>).
	RuntimesDir string `json:"runtimesDir"`
	// AppEnvDir: uygulama ortam değişkeni dosyaları (root 0600).
	AppEnvDir string `json:"appEnvDir"`
	// SystemdUnitDir: orion-app-*.service dosyalarının yazıldığı dizin.
	SystemdUnitDir string `json:"systemdUnitDir"`
	// PHPDir: /etc/php (sürüm/fpm/pool.d yapısı).
	PHPDir string `json:"phpDir"`
	// PHPRunDir: PHP-FPM socket dizini.
	PHPRunDir string `json:"phpRunDir"`
	// NodeDistURL: Node.js resmi dağıtım adresi.
	NodeDistURL string `json:"nodeDistUrl"`

	// MySQL yönetimi (Faz 4). Boşsa root, Unix socket üzerinden auth_socket ile bağlanır.
	MySQLDefaultsFile string `json:"mysqlDefaultsFile"`
	// Panelin dokunamayacağı veritabanları ve kullanıcılar (sistem olanlara ek olarak).
	MySQLProtectedDatabases []string `json:"mysqlProtectedDatabases"`
	MySQLProtectedUsers     []string `json:"mysqlProtectedUsers"`

	Token            string           `json:"-"`
	CompiledPatterns []*regexp.Regexp `json:"-"`
}

// Default, production için güvenli varsayılanlardır.
func Default() Config {
	return Config{
		Listen:           "unix:///run/orion/agent.sock",
		SocketGroup:      "orion",
		AllowedUsers:     []string{"orion"},
		TokenFile:        "/etc/orion/agent.token",
		Services:         []string{"nginx", "mysql", "ssh", "ufw", "docker", "orion-api", "orion-web"},
		CriticalServices: []string{"ssh", "nginx", "mysql", "orion-api", "orion-web"},
		ServicePatterns:  []string{`^php[0-9]\.[0-9]-fpm$`, `^pm2-[a-z0-9_-]{1,32}$`, `^orion-app-[a-z0-9-]{1,64}$`},
		DiskPath:         "/",
		AllowReboot:      true,

		InstallDir:    "/opt/orion",
		ConfigDir:     "/etc/orion",
		DataDir:       "/var/lib/orion",
		PanelServices: []string{"orion-agent", "orion-api", "orion-web"},

		SiteRoots:         []string{"/var/www"},
		SiteUser:          "www-data",
		NginxAvailableDir: "/etc/nginx/sites-available",
		NginxEnabledDir:   "/etc/nginx/sites-enabled",
		AcmeRoot:          "/var/www/letsencrypt",
		LetsEncryptDir:    "/etc/letsencrypt",
		TrashDir:          "/var/backups/orion/deleted",
		BackupDir:         "/var/backups/orion/backups",
		DNSResolvers:      []string{"1.1.1.1:53", "8.8.8.8:53"},

		UploadDir:               "/var/lib/orion/uploads",
		RuntimesDir:             "/opt/orion/runtimes",
		AppEnvDir:               "/etc/orion/apps",
		SystemdUnitDir:          "/etc/systemd/system",
		PHPDir:                  "/etc/php",
		PHPRunDir:               "/run/php",
		NodeDistURL:             "https://nodejs.org/dist",
		MySQLProtectedDatabases: []string{"orion_panel"},
		MySQLProtectedUsers:     []string{"orion", "orion_panel"},
	}
}

// builtinPatterns, mevcut kurulumların agent.json dosyası değişmeden tanınan ek servislerdir.
var builtinPatterns = regexp.MustCompile(`^(mariadb|postgresql|postgresql@[0-9]{1,2}-[a-z0-9_-]{1,32}|redis-server|apache2|fail2ban|memcached|mongod|certbot)$`)

// builtinCritical: durdurulursa panel veya siteler çalışmaz; yalnızca yeniden başlatılabilir.
var builtinCritical = map[string]bool{"mariadb": true}

var serviceNameRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9@._-]{0,127}$`)

// Load, dosyayı okur (yoksa varsayılanlar), ortam değişkenlerini uygular ve doğrular.
func Load(path string) (Config, error) {
	cfg := Default()
	if path != "" {
		data, err := os.ReadFile(path)
		switch {
		case err == nil:
			dec := json.NewDecoder(strings.NewReader(string(data)))
			dec.DisallowUnknownFields()
			if err := dec.Decode(&cfg); err != nil {
				return cfg, fmt.Errorf("yapılandırma okunamadı (%s): %w", path, err)
			}
		case errors.Is(err, os.ErrNotExist):
			// varsayılanlarla devam
		default:
			return cfg, err
		}
	}
	if v := os.Getenv("ORION_AGENT_LISTEN"); v != "" {
		cfg.Listen = v
	}
	if os.Getenv("ORION_AGENT_DEV") == "1" {
		cfg.Dev = true
	}

	token := strings.TrimSpace(os.Getenv("ORION_AGENT_TOKEN"))
	if token == "" {
		raw, err := os.ReadFile(cfg.TokenFile)
		if err != nil {
			return cfg, fmt.Errorf("token dosyası okunamadı (%s): %w", cfg.TokenFile, err)
		}
		token = strings.TrimSpace(string(raw))
	}
	cfg.Token = token
	return cfg, cfg.validate()
}

func (c *Config) validate() error {
	if len(c.Token) < 32 {
		return errors.New("agent token en az 32 karakter olmalı")
	}
	switch {
	case strings.HasPrefix(c.Listen, "unix:///"):
	case strings.HasPrefix(c.Listen, "tcp://127.0.0.1:"):
		if !c.Dev {
			return errors.New("TCP dinleme yalnızca geliştirme modunda (dev) kullanılabilir")
		}
	default:
		return fmt.Errorf("geçersiz listen adresi: %q (unix:///... veya tcp://127.0.0.1:PORT)", c.Listen)
	}
	if len(c.PanelServices) == 0 {
		return errors.New("panelServices boş olamaz")
	}
	for _, s := range append(append([]string{}, c.Services...), c.PanelServices...) {
		if !serviceNameRe.MatchString(s) {
			return fmt.Errorf("geçersiz servis adı: %q", s)
		}
	}
	for _, p := range append([]string{c.InstallDir, c.ConfigDir, c.DataDir, c.NginxAvailableDir, c.NginxEnabledDir, c.AcmeRoot, c.LetsEncryptDir, c.TrashDir, c.BackupDir, c.UploadDir, c.RuntimesDir, c.AppEnvDir, c.SystemdUnitDir, c.PHPDir, c.PHPRunDir}, c.SiteRoots...) {
		if !filepath.IsAbs(p) || filepath.Clean(p) != p || p == "/" {
			return fmt.Errorf("geçersiz yol (mutlak, temiz ve kök dışı olmalı): %q", p)
		}
	}
	if !strings.HasPrefix(c.NodeDistURL, "https://") {
		return errors.New("nodeDistUrl https:// ile başlamalı")
	}
	if len(c.SiteRoots) == 0 {
		return errors.New("en az bir site kök dizini (siteRoots) gerekli")
	}
	c.CompiledPatterns = c.CompiledPatterns[:0]
	for _, p := range c.ServicePatterns {
		re, err := regexp.Compile(p)
		if err != nil {
			return fmt.Errorf("geçersiz servis deseni %q: %w", p, err)
		}
		if !strings.HasPrefix(p, "^") || !strings.HasSuffix(p, "$") {
			return fmt.Errorf("servis deseni ^...$ ile sınırlandırılmalı: %q", p)
		}
		c.CompiledPatterns = append(c.CompiledPatterns, re)
	}
	return nil
}

// IsPanelService, servisin panelin kendisine ait olup olmadığını döndürür.
func (c *Config) IsPanelService(name string) bool {
	for _, s := range c.PanelServices {
		if s == name {
			return true
		}
	}
	return false
}

// ServiceCritical, servisin durdurulması engellenen kritik bir servis olup olmadığını döndürür.
func (c *Config) ServiceCritical(name string) bool {
	if builtinCritical[name] || c.IsPanelService(name) {
		return true
	}
	for _, s := range c.CriticalServices {
		if s == name {
			return true
		}
	}
	return false
}

// ServiceAllowed, servis adının allowlist'te olup olmadığını döndürür.
func (c *Config) ServiceAllowed(name string) bool {
	if !serviceNameRe.MatchString(name) {
		return false
	}
	for _, s := range c.Services {
		if s == name {
			return true
		}
	}
	for _, re := range c.CompiledPatterns {
		if re.MatchString(name) {
			return true
		}
	}
	return builtinPatterns.MatchString(name)
}
