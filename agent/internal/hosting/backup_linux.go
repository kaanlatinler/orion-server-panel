//go:build linux

package hosting

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func freeBytes(dir string) (int64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return 0, err
	}
	return int64(st.Bavail) * int64(st.Bsize), nil
}

// RestoreFiles, site dizinini yedekten geri yükler. Arşiv önce aynı dosya sistemindeki
// root'a ait bir hazırlık dizinine açılır, sahiplik site kullanıcısına verilir, mevcut
// logs dizini korunur ve dizinler yer değiştirilir. Bir adım başarısız olursa mevcut site
// dizinine dokunulmamış olur.
func (m *Manager) RestoreFiles(ctx context.Context, name, rootPath, id, sum string) error {
	if !ValidHostname(name) {
		return opErr("geçersiz alan adı: %q", name)
	}
	if _, err := RootFor(m.Cfg.SiteRoots, name, rootPath); err != nil {
		return opErr("%v", err)
	}
	path, err := m.BackupPath("files", id)
	if err != nil {
		return err
	}
	if err := verifyBackup(path, sum); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	ident, err := m.Identity(ctx, name, rootPath)
	if err != nil {
		return err
	}
	parent := filepath.Dir(rootPath)
	staging := filepath.Join(parent, ".orion-restore-"+id)
	old := filepath.Join(parent, ".orion-old-"+id)
	_ = os.RemoveAll(staging)
	if err := os.Mkdir(staging, 0o700); err != nil {
		return opErr("hazırlık dizini oluşturulamadı: %v", err)
	}
	cleanStaging := true
	defer func() {
		if cleanStaging {
			_ = os.RemoveAll(staging)
		}
	}()
	if err := m.requireFreeAt(parent, dirSize(rootPath)); err != nil {
		return err
	}
	res, err := m.Run(ctx, 6*time.Hour, "tar", "--extract", "--gzip", "--file", path,
		"--directory", staging, "--no-same-owner", "--delay-directory-restore")
	if err != nil {
		return opErr("tar çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		return opErr("arşiv açılamadı: %s", strings.TrimSpace(res.Stderr))
	}
	// Arşivden gelen her şey site kullanıcısına ait olur (kök ve logs siteLayout ile düzeltilir).
	entries, _ := os.ReadDir(staging)
	for _, e := range entries {
		if e.Name() == "logs" {
			_ = os.RemoveAll(filepath.Join(staging, "logs"))
			continue
		}
		_ = chownTree(filepath.Join(staging, e.Name()), ident.UID, ident.GID)
	}
	// Mevcut loglar korunur.
	if st, err := os.Lstat(filepath.Join(rootPath, "logs")); err == nil && st.IsDir() {
		if err := os.Rename(filepath.Join(rootPath, "logs"), filepath.Join(staging, "logs")); err != nil {
			return opErr("log dizini taşınamadı: %v", err)
		}
	}
	_ = os.RemoveAll(old)
	if _, err := os.Lstat(rootPath); err == nil {
		if err := os.Rename(rootPath, old); err != nil {
			_ = os.Rename(filepath.Join(staging, "logs"), filepath.Join(rootPath, "logs"))
			return opErr("mevcut site dizini taşınamadı: %v", err)
		}
	}
	if err := os.Rename(staging, rootPath); err != nil {
		_ = os.Rename(old, rootPath)
		return opErr("geri yüklenen dizin yerine konamadı: %v", err)
	}
	cleanStaging = false
	if err := m.siteLayout(rootPath, ident); err != nil {
		return err
	}
	_ = os.RemoveAll(old)
	return nil
}

func (m *Manager) requireFreeAt(dir string, need int64) error {
	free, err := freeBytes(dir)
	if err != nil {
		return nil
	}
	if free < need+512<<20 {
		return opErr("geri yükleme için yeterli disk alanı yok: tahmini %s gerekli, %s boş", humanBytes(need+512<<20), humanBytes(free))
	}
	return nil
}
