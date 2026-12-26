package hosting

// Sistem koruması: dosya yöneticisi ve yapılandırma düzenleyicisi root yetkisiyle çalışır.
// Bu katman panelin kendisini ve sistemin açılması / erişilebilir kalması için gerekli
// dosyaları kazayla silmeye karşı korur ve gizli anahtarların arayüze çıkmasını engeller.
// Tüm denetimler sembolik bağlantıları çözülmüş gerçek yol üzerinde yapılır.

import (
	"path"
	"path/filepath"
	"strings"
)

type guardOp int

const (
	// guardRead: dosya içeriğini okuma / indirme / kopyalama.
	guardRead guardOp = iota
	// guardWrite: var olan dosyanın içeriğini değiştirme.
	guardWrite
	// guardCreate: bu yolda yeni öğe oluşturma.
	guardCreate
	// guardRemove: silme, taşıma, yeniden adlandırma.
	guardRemove
	// guardAttr: izin veya sahiplik değiştirme.
	guardAttr
)

// Sanal dosya sistemleri: içerikleri çekirdeğe aittir, değiştirilemez.
var virtualDirs = []string{"/proc", "/sys", "/dev", "/run"}

// İçinde hiçbir değişiklik yapılamayan sistem dizinleri (paket yöneticisine veya bir servise ait).
var frozenDirs = []string{
	"/boot", "/usr/bin", "/usr/sbin", "/usr/lib", "/usr/lib64", "/usr/libexec", "/lost+found",
	"/var/lib/dpkg", "/var/lib/mysql", "/var/lib/postgresql", "/var/lib/systemd",
}

// Değiştirilemeyen ve silinemeyen kimlik doğrulama dosyaları.
var frozenFiles = []string{
	"/etc/passwd", "/etc/passwd-", "/etc/shadow", "/etc/shadow-", "/etc/group", "/etc/group-",
	"/etc/gshadow", "/etc/gshadow-", "/etc/sudoers", "/etc/subuid", "/etc/subgid", "/etc/machine-id",
}

// Düzenlenebilir ama silinemeyen / taşınamayan / izinleri değiştirilemeyen öğeler.
// Bu yolların üst dizinleri de aynı korumadadır.
var pinnedPaths = []string{
	"/etc/fstab", "/etc/hosts", "/etc/hostname", "/etc/resolv.conf", "/etc/nsswitch.conf", "/etc/ld.so.conf",
	"/etc/ssh/sshd_config", "/etc/nginx/nginx.conf", "/etc/nginx/sites-available", "/etc/nginx/sites-enabled", "/etc/nginx/conf.d",
	"/etc/systemd/system", "/etc/pam.d", "/etc/security", "/etc/apt", "/etc/netplan", "/etc/ufw", "/etc/mysql", "/etc/postgresql",
	"/etc/sudoers.d", "/etc/letsencrypt", "/etc/ssl/certs", "/etc/ssl/private", "/etc/php", "/etc/default", "/etc/cron.d",
	"/root/.ssh", "/var/lib", "/var/log", "/var/www", "/var/cache", "/var/spool", "/var/backups", "/var/tmp", "/usr/local/bin", "/usr/share",
}

func (m *Manager) panelDirs() []string {
	return []string{
		m.Cfg.InstallDir, m.Cfg.ConfigDir, m.Cfg.DataDir, filepath.Join("/var/log", filepath.Base(m.Cfg.DataDir)), filepath.Dir(m.Cfg.BackupDir), filepath.Dir(m.Cfg.UploadDir), filepath.Dir(m.Cfg.AppEnvDir),
	}
}

func (m *Manager) isPanelFile(p string) bool {
	dir, base := path.Split(p)
	switch path.Clean(dir) {
	case "/etc/systemd/system":
		for _, s := range m.Cfg.PanelServices {
			u := s + ".service"
			if base == u || base == u+".d" {
				return true
			}
		}
	case "/usr/local/bin", "/usr/local/sbin":
		return base == "orion-doctor" || base == "orion-admin" || base == "orion-panel-admin"
	}
	return false
}

func within(dir, p string) bool {
	return p == dir || strings.HasPrefix(p, strings.TrimSuffix(dir, "/")+"/")
}

func withinAny(dirs []string, p string) bool {
	for _, d := range dirs {
		if within(d, p) {
			return true
		}
	}
	return false
}

// isSecretPath, içeriği panelde hiçbir zaman gösterilmeyen dosyaları belirler.
func (m *Manager) isSecretPath(p string) bool {
	base := path.Base(p)
	switch {
	case strings.HasPrefix(p, "/etc/shadow"), strings.HasPrefix(p, "/etc/gshadow"):
		return true
	case within(m.Cfg.ConfigDir, p) || within("/etc/ssl/private", p):
		return true
	case within("/etc/ssh", p) && strings.HasPrefix(base, "ssh_host_") && !strings.HasSuffix(base, ".pub"):
		return true
	case within("/etc/letsencrypt", p) && (strings.HasPrefix(base, "privkey") || within("/etc/letsencrypt/accounts", p) || within("/etc/letsencrypt/keys", p)):
		return true
	case path.Base(path.Dir(p)) == ".ssh" && strings.HasPrefix(base, "id_") && !strings.HasSuffix(base, ".pub"):
		return true
	case p == "/etc/mysql/debian.cnf":
		return true
	}
	return false
}

// guard, gerçek yol p üzerinde işleme izin verilip verilmediğini denetler.
func (m *Manager) guard(p string, op guardOp) error {
	if op == guardRead {
		if m.isSecretPath(p) {
			return opErr("%s gizli anahtar veya parola içerir; içeriği panelde gösterilmez", p)
		}
		if within(m.Cfg.DataDir, p) || within(filepath.Dir(m.Cfg.UploadDir), p) || within(filepath.Dir(m.Cfg.AppEnvDir), p) {
			return opErr("%s panelin iç verisidir; içeriği gösterilmez", p)
		}
		return nil
	}
	if p == "/" {
		return opErr("kök dizin (/) değiştirilemez")
	}
	if withinAny(m.panelDirs(), p) || m.isPanelFile(p) {
		return opErr("%s panelin kendisine ait; panelden değiştirilemez", p)
	}
	if withinAny(virtualDirs, p) {
		return opErr("%s çekirdeğe ait sanal bir dizindedir; değiştirilemez", p)
	}
	if withinAny(frozenDirs, p) {
		return opErr("%s korunan bir sistem dizinindedir; buradaki dosyalar paket yöneticisi veya ilgili servis tarafından yönetilir", p)
	}
	if contains(frozenFiles, p) || (m.isSecretPath(p) && op != guardCreate) {
		return opErr("%s kritik bir sistem dosyasıdır; panelden değiştirilemez", p)
	}
	if op == guardWrite || op == guardCreate {
		return nil
	}
	// Silme / taşıma / izin: üst düzey dizinler ve korunan yolların tüm üst dizinleri.
	if strings.Count(p, "/") == 1 && path.Dir(p) == "/" {
		if op == guardAttr || topLevelSystem[p] {
			return opErr("%s üst düzey bir sistem dizinidir; silinemez, taşınamaz ve izinleri değiştirilemez", p)
		}
	}
	protected := append(append(append(append([]string{}, pinnedPaths...), frozenDirs...), frozenFiles...), m.panelDirs()...)
	protected = append(protected, m.Cfg.SiteRoots...)
	for _, q := range protected {
		if within(p, q) {
			return opErr("%s sunucunun çalışması için gerekli (%s); silinemez, taşınamaz ve izinleri değiştirilemez", p, q)
		}
	}
	return nil
}

var topLevelSystem = map[string]bool{
	"/bin": true, "/boot": true, "/dev": true, "/etc": true, "/home": true, "/lib": true, "/lib32": true, "/lib64": true, "/libx32": true,
	"/media": true, "/mnt": true, "/opt": true, "/proc": true, "/root": true, "/run": true, "/sbin": true, "/snap": true, "/srv": true,
	"/sys": true, "/tmp": true, "/usr": true, "/var": true,
}
