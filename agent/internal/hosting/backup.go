package hosting

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"orion/agent/internal/execx"
)

// Yedek dosyaları BackupDir altında yalnızca kimlikten türetilmiş adlarla tutulur;
// istemci hiçbir zaman dosya yolu göndermez.
var backupIDRe = regexp.MustCompile(`^c[a-z0-9]{20,32}$`)

// BackupKinds, yedek türü -> dosya uzantısı.
var BackupKinds = map[string]string{
	"files":    ".tar.gz",
	"database": ".sql.gz",
	"config":   ".tar.gz",
}

// BackupInfo, oluşturulan yedeğin bilgisidir.
type BackupInfo struct {
	File   string `json:"file"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

// BackupPath, yedek dosyasının yolunu döndürür.
func (m *Manager) BackupPath(kind, id string) (string, error) {
	ext, ok := BackupKinds[kind]
	if !ok {
		return "", opErr("geçersiz yedek türü: %q", kind)
	}
	if !backupIDRe.MatchString(id) {
		return "", opErr("geçersiz yedek kimliği")
	}
	return filepath.Join(m.Cfg.BackupDir, id+ext), nil
}

func (m *Manager) ensureBackupDir() error {
	if err := os.MkdirAll(m.Cfg.BackupDir, 0o700); err != nil {
		return opErr("yedek dizini oluşturulamadı: %v", err)
	}
	st, err := os.Lstat(m.Cfg.BackupDir)
	if err != nil || !st.IsDir() {
		return opErr("yedek dizini geçersiz: %s", m.Cfg.BackupDir)
	}
	return os.Chmod(m.Cfg.BackupDir, 0o700)
}

// requireFree, yedek dizininde en az need bayt (+512 MB pay) boş alan olduğunu doğrular.
func (m *Manager) requireFree(need int64) error {
	free, err := freeBytes(m.Cfg.BackupDir)
	if err != nil {
		return nil // ölçülemiyorsa engelleme
	}
	if free < need+512<<20 {
		return opErr("yedek için yeterli disk alanı yok: tahmini %s gerekli, %s boş", humanBytes(need+512<<20), humanBytes(free))
	}
	return nil
}

func humanBytes(n int64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for v := n / unit; v >= unit; v /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(n)/float64(div), "KMGTPE"[exp])
}

// finalize, geçici dosyayı sağlama toplamıyla birlikte kalıcı ada taşır.
func finalize(tmp, final string) (BackupInfo, error) {
	f, err := os.Open(tmp)
	if err != nil {
		return BackupInfo{}, opErr("yedek okunamadı: %v", err)
	}
	h := sha256.New()
	n, err := io.Copy(h, f)
	f.Close()
	if err != nil {
		return BackupInfo{}, opErr("yedek okunamadı: %v", err)
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		return BackupInfo{}, opErr("izin ayarlanamadı: %v", err)
	}
	if err := os.Rename(tmp, final); err != nil {
		return BackupInfo{}, opErr("yedek kaydedilemedi: %v", err)
	}
	return BackupInfo{File: filepath.Base(final), Size: n, SHA256: hex.EncodeToString(h.Sum(nil))}, nil
}

// verifyBackup, yedeğin var olduğunu ve sağlama toplamının beklenenle eşleştiğini doğrular.
func verifyBackup(path, want string) error {
	f, err := os.OpenFile(path, os.O_RDONLY|syscallNoFollow, 0)
	if err != nil {
		if os.IsNotExist(err) {
			return opErr("yedek dosyası bulunamadı (silinmiş olabilir)")
		}
		return opErr("yedek açılamadı: %v", err)
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil || !st.Mode().IsRegular() {
		return opErr("yedek dosyası geçersiz")
	}
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return opErr("yedek okunamadı: %v", err)
	}
	if got := hex.EncodeToString(h.Sum(nil)); want == "" || got != want {
		return opErr("yedek dosyası bozuk veya değiştirilmiş (sağlama toplamı eşleşmiyor)")
	}
	return nil
}

// dirSize, ağacın toplam boyutunu (sembolik bağlantıları izlemeden) hesaplar.
func dirSize(root string) int64 {
	var total int64
	_ = filepath.WalkDir(root, func(_ string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() {
			if info, err := d.Info(); err == nil {
				total += info.Size()
			}
		}
		return nil
	})
	return total
}

// BackupFiles, site dizinini (logs ve tmp hariç) tar.gz olarak yedekler.
func (m *Manager) BackupFiles(ctx context.Context, name, rootPath, id string) (BackupInfo, error) {
	if !ValidHostname(name) {
		return BackupInfo{}, opErr("geçersiz alan adı: %q", name)
	}
	if _, err := RootFor(m.Cfg.SiteRoots, name, rootPath); err != nil {
		return BackupInfo{}, opErr("%v", err)
	}
	if st, err := os.Lstat(rootPath); err != nil || !st.IsDir() {
		return BackupInfo{}, opErr("site dizini bulunamadı: %s", rootPath)
	}
	final, err := m.BackupPath("files", id)
	if err != nil {
		return BackupInfo{}, err
	}
	if err := m.ensureBackupDir(); err != nil {
		return BackupInfo{}, err
	}
	if _, err := os.Lstat(final); err == nil {
		return BackupInfo{}, opErr("bu kimlikle bir yedek zaten var")
	}
	if err := m.requireFree(dirSize(rootPath)); err != nil {
		return BackupInfo{}, err
	}
	tmp := final + ".part"
	defer os.Remove(tmp)
	res, err := m.Run(ctx, 6*time.Hour, "tar", "--create", "--gzip", "--file", tmp,
		"--directory", rootPath, "--one-file-system", "--numeric-owner",
		"--exclude=./logs", "--exclude=./tmp", "--exclude=./.home/.cache", ".")
	if err != nil {
		return BackupInfo{}, opErr("tar çalıştırılamadı: %v", err)
	}
	// 1: bazı dosyalar okunurken değişti (yedek yine de kullanılabilir).
	if res.ExitCode != 0 && res.ExitCode != 1 {
		return BackupInfo{}, opErr("site dosyaları yedeklenemedi: %s", strings.TrimSpace(res.Stderr))
	}
	return finalize(tmp, final)
}

// BackupDatabase, veritabanını mysqldump ile gzip'li olarak yedekler.
func (m *Manager) BackupDatabase(ctx context.Context, engine, name, id string) (BackupInfo, error) {
	if err := m.checkEngineDB(engine, name, false); err != nil {
		return BackupInfo{}, err
	}
	if engine != "postgres" && systemDBs[strings.ToLower(name)] {
		return BackupInfo{}, opErr("sistem veritabanları panelden yedeklenmez")
	}
	final, err := m.BackupPath("database", id)
	if err != nil {
		return BackupInfo{}, err
	}
	if err := m.ensureBackupDir(); err != nil {
		return BackupInfo{}, err
	}
	if _, err := os.Lstat(final); err == nil {
		return BackupInfo{}, opErr("bu kimlikle bir yedek zaten var")
	}
	if size := m.dbSize(ctx, engine, name); size > 0 {
		if err := m.requireFree(size / 2); err != nil {
			return BackupInfo{}, err
		}
	}
	tmp := final + ".part"
	defer os.Remove(tmp)
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return BackupInfo{}, opErr("yedek dosyası oluşturulamadı: %v", err)
	}
	gz := gzip.NewWriter(f)
	err = m.dumpDB(ctx, engine, name, gz)
	cerr := gz.Close()
	if ferr := f.Close(); cerr == nil {
		cerr = ferr
	}
	if err != nil {
		return BackupInfo{}, err
	}
	if cerr != nil {
		return BackupInfo{}, opErr("yedek yazılamadı: %v", cerr)
	}
	return finalize(tmp, final)
}

// RestoreDatabase, veritabanını yedekten geri yükler: veritabanı aynı karakter setiyle
// yeniden oluşturulur ve döküm içe aktarılır. Döküm panelin kendi oluşturduğu, sağlama
// toplamı doğrulanmış bir dosyadır; görünüm/rutin sahipliklerini (DEFINER) korumak için
// root ile ve yalnızca hedef veritabanı seçili olarak çalıştırılır. Veritabanı düzeyindeki
// yetkiler MySQL'de korunur.
func (m *Manager) RestoreDatabase(ctx context.Context, engine, name, id, sum string) error {
	if err := m.checkEngineDB(engine, name, true); err != nil {
		return err
	}
	path, err := m.BackupPath("database", id)
	if err != nil {
		return err
	}
	if err := verifyBackup(path, sum); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscallNoFollow, 0)
	if err != nil {
		return opErr("yedek açılamadı: %v", err)
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return opErr("yedek açılamadı (gzip): %v", err)
	}
	defer gz.Close()
	if engine == "postgres" {
		return m.pgReplace(ctx, name, gz)
	}
	return m.mysqlReplace(ctx, name, gz)
}

// mysqlReplace, veritabanını aynı karakter setiyle yeniden oluşturup dökümü içe aktarır.
func (m *Manager) mysqlReplace(ctx context.Context, name string, r io.Reader) error {
	charset, collation := "utf8mb4", "utf8mb4_unicode_ci"
	if rows, err := m.sql(ctx, fmt.Sprintf("SELECT DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=%s;", sqlString(name))); err == nil && len(rows) == 1 && len(rows[0]) == 2 {
		charset, collation = rows[0][0], rows[0][1]
	}
	if !charsetRe.MatchString(charset) || !collateRe.MatchString(collation) {
		charset, collation = "utf8mb4", "utf8mb4_unicode_ci"
	}
	if _, err := m.sql(ctx, fmt.Sprintf("DROP DATABASE IF EXISTS %s;\nCREATE DATABASE %s CHARACTER SET %s COLLATE %s;", ident(name), ident(name), charset, collation)); err != nil {
		return err
	}
	res, err := execx.RunIO(ctx, 6*time.Hour, r, io.Discard, "mysql", m.mysqlArgs("--default-character-set=utf8mb4", "--binary-mode", "--", name)...)
	if err != nil {
		return opErr("geri yükleme çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		return opErr("geri yükleme başarısız: %s", mysqlError(res.Stderr))
	}
	return nil
}

// DeleteBackup, yedek dosyasını siler (yoksa hata vermez).
func (m *Manager) DeleteBackup(kind, id string) error {
	path, err := m.BackupPath(kind, id)
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return opErr("yedek silinemedi: %v", err)
	}
	return nil
}

// OpenBackup, indirme için yedeği açar (yalnızca normal dosya, sembolik bağlantı değil).
func (m *Manager) OpenBackup(kind, id string) (*os.File, os.FileInfo, error) {
	path, err := m.BackupPath(kind, id)
	if err != nil {
		return nil, nil, err
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscallNoFollow, 0)
	if err != nil {
		return nil, nil, opErr("yedek bulunamadı")
	}
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		f.Close()
		return nil, nil, opErr("yedek geçersiz")
	}
	return f, st, nil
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
