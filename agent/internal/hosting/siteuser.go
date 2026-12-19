package hosting

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// SiteUsername, siteye özel sistem kullanıcısının adıdır. Alan adından türetilir ve değişmez.
// Örn. "os-3f2a9c81d04e" (Linux kullanıcı adı sınırı: 32 karakter).
func SiteUsername(name string) string {
	sum := sha256.Sum256([]byte(name))
	return "os-" + hex.EncodeToString(sum[:])[:12]
}

// SiteIdentity, site kullanıcısının kimliğidir.
type SiteIdentity struct {
	User string
	UID  int
	GID  int
}

// HomeDir, site kullanıcısının yazılabilir ev dizinidir (npm/composer önbelleği vb.).
func HomeDir(rootPath string) string { return filepath.Join(rootPath, ".home") }

// TmpDir, PHP ve uygulamaların geçici dizinidir.
func TmpDir(rootPath string) string { return filepath.Join(rootPath, "tmp") }

// ensureSiteUser, siteye özel ayrıcalıksız kullanıcıyı oluşturur (yoksa) ve web sunucusu kullanıcısını
// (www-data) bu kullanıcının grubuna ekler; böylece site dosyaları dışarıya kapalı (0750) tutulabilir.
func (m *Manager) ensureSiteUser(ctx context.Context, name, rootPath string) (SiteIdentity, error) {
	username := SiteUsername(name)
	uid, gid := lookupUser(username)
	if uid < 0 {
		res, err := m.Run(ctx, 30*time.Second, "useradd",
			"--system", "--user-group", "--no-create-home",
			"--home-dir", HomeDir(rootPath),
			"--shell", "/usr/sbin/nologin",
			"--comment", "Orion site "+name,
			username)
		if err != nil {
			return SiteIdentity{}, opErr("site kullanıcısı oluşturulamadı: %v", err)
		}
		if res.ExitCode != 0 {
			return SiteIdentity{}, opErr("site kullanıcısı oluşturulamadı: %s", strings.TrimSpace(res.Stderr))
		}
		uid, gid = lookupUser(username)
		if uid < 0 {
			return SiteIdentity{}, opErr("site kullanıcısı oluşturuldu ancak bulunamadı: %s", username)
		}
	}
	if uid == 0 || gid == 0 {
		return SiteIdentity{}, opErr("site kullanıcısı root olamaz")
	}
	// Web sunucusu kullanıcısı site grubunda olmalı (nginx reload ile yeni gruplar etkinleşir).
	if web := m.Cfg.SiteUser; web != "" && !userInGroup(web, username) {
		if res, err := m.Run(ctx, 30*time.Second, "usermod", "--append", "--groups", username, web); err != nil || res.ExitCode != 0 {
			return SiteIdentity{}, opErr("%s kullanıcısı site grubuna eklenemedi: %v %s", web, err, strings.TrimSpace(res.Stderr))
		}
	}
	return SiteIdentity{User: username, UID: uid, GID: gid}, nil
}

func userInGroup(user, group string) bool {
	data, err := os.ReadFile("/etc/group")
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(data), "\n") {
		parts := strings.Split(line, ":")
		if len(parts) == 4 && parts[0] == group {
			for _, u := range strings.Split(parts[3], ",") {
				if u == user {
					return true
				}
			}
		}
	}
	return false
}

// SiteLayout, site kök dizininin sahiplik düzenini kurar:
//
//	<root>          root:<site> 0750  (site kullanıcısı log dizinini değiştiremez)
//	<root>/logs     root:<site> 0750  (Nginx root olarak yazar)
//	<root>/.home    <site>      0700
//	<root>/tmp      <site>      0700
//	diğer her şey   <site>
//
// Faz 2'de www-data sahipliğiyle oluşturulmuş dizinler tek seferlik olarak site kullanıcısına devredilir.
func (m *Manager) siteLayout(rootPath string, id SiteIdentity) error {
	if err := os.MkdirAll(rootPath, 0o750); err != nil {
		return opErr("site dizini oluşturulamadı: %v", err)
	}
	realRoot, err := filepath.EvalSymlinks(rootPath)
	if err != nil || realRoot != rootPath {
		return opErr("site kök dizini sembolik bağlantı olamaz: %s", rootPath)
	}
	st, err := os.Lstat(rootPath)
	if err != nil {
		return opErr("site dizini okunamadı: %v", err)
	}
	needsMigration := false
	if uid, gid, ok := statOwner(st); ok {
		needsMigration = uid != 0 || gid != id.GID
	}
	if os.Geteuid() != 0 {
		// Yalnızca testler: sahiplik değiştirilemez.
		return nil
	}
	if err := os.Chown(rootPath, 0, id.GID); err != nil {
		return opErr("site dizini sahipliği ayarlanamadı: %v", err)
	}
	if err := os.Chmod(rootPath, 0o750); err != nil {
		return opErr("site dizini izinleri ayarlanamadı: %v", err)
	}
	logs := filepath.Join(rootPath, "logs")
	if err := ensureDirExact(logs, 0o750, 0, id.GID); err != nil {
		return err
	}
	for _, d := range []string{HomeDir(rootPath), TmpDir(rootPath)} {
		if err := ensureDirExact(d, 0o700, id.UID, id.GID); err != nil {
			return err
		}
	}
	if needsMigration {
		entries, _ := os.ReadDir(rootPath)
		for _, e := range entries {
			if e.Name() == "logs" {
				continue
			}
			_ = chownTree(filepath.Join(rootPath, e.Name()), id.UID, id.GID)
		}
	}
	return nil
}

// ensureDirExact, dizini (sembolik bağlantı değilse) verilen sahip ve izinlerle oluşturur/düzeltir.
func ensureDirExact(p string, mode fs.FileMode, uid, gid int) error {
	st, err := os.Lstat(p)
	switch {
	case err == nil && st.Mode()&fs.ModeSymlink != 0:
		return opErr("%s sembolik bağlantı olamaz", p)
	case err == nil && !st.IsDir():
		return opErr("%s bir dizin değil", p)
	case os.IsNotExist(err):
		if err := os.Mkdir(p, mode); err != nil {
			return opErr("dizin oluşturulamadı %s: %v", p, err)
		}
	case err != nil:
		return opErr("dizin okunamadı %s: %v", p, err)
	}
	if err := os.Lchown(p, uid, gid); err != nil {
		return opErr("dizin sahipliği ayarlanamadı %s: %v", p, err)
	}
	return os.Chmod(p, mode)
}

// chownTree, sembolik bağlantıları izlemeden ağacın sahipliğini değiştirir.
func chownTree(root string, uid, gid int) error {
	return filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		return os.Lchown(p, uid, gid)
	})
}

// mkdirAllAs, base altındaki dir yolunu (base dahil değil) site kullanıcısına ait dizinlerle oluşturur.
// Yol üzerindeki hiçbir bileşen sembolik bağlantı olamaz.
func mkdirAllAs(base, dir string, id SiteIdentity) error {
	if err := CleanUnder(base, dir); err != nil {
		return opErr("%v", err)
	}
	rel, _ := filepath.Rel(base, dir)
	if rel == "." {
		return nil
	}
	cur := base
	for _, seg := range strings.Split(rel, "/") {
		cur = filepath.Join(cur, seg)
		st, err := os.Lstat(cur)
		switch {
		case err == nil && st.Mode()&fs.ModeSymlink != 0:
			return opErr("%s sembolik bağlantı; işlem güvenlik nedeniyle durduruldu", cur)
		case err == nil && !st.IsDir():
			return opErr("%s bir dizin değil", cur)
		case err == nil:
			continue
		case os.IsNotExist(err):
			if err := os.Mkdir(cur, 0o755); err != nil {
				return opErr("dizin oluşturulamadı %s: %v", cur, err)
			}
			if err := os.Lchown(cur, id.UID, id.GID); err != nil {
				return opErr("dizin sahipliği ayarlanamadı %s: %v", cur, err)
			}
		default:
			return opErr("dizin okunamadı %s: %v", cur, err)
		}
	}
	return nil
}

