package hosting

// Klasör ve yapılandırma yedekleri, sunucudaki mevcut yedeklerin keşfi ve geri yükleme ön denetimi.

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"compress/bzip2"
	"context"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// ConfigPart, yapılandırma yedeğinin bir bölümüdür.
type ConfigPart struct {
	Name       string `json:"name"`
	Label      string `json:"label"`
	Present    bool   `json:"present"`
	Restorable bool   `json:"restorable"`
	paths      []string
}

func (m *Manager) configParts() []ConfigPart {
	parts := []ConfigPart{
		{Name: "nginx", Label: "Nginx", Restorable: true, paths: []string{m.nginxRoot()}},
		{Name: "ssl", Label: "SSL sertifikaları (Let's Encrypt)", Restorable: true, paths: []string{m.Cfg.LetsEncryptDir}},
		{Name: "php", Label: "PHP", Restorable: true, paths: []string{m.Cfg.PHPDir}},
		{Name: "mysql", Label: "MySQL / MariaDB ayarları", paths: []string{"/etc/mysql"}},
		{Name: "postgresql", Label: "PostgreSQL ayarları", paths: []string{"/etc/postgresql"}},
		{Name: "ssh", Label: "SSH", paths: []string{"/etc/ssh"}},
		{Name: "systemd", Label: "Servis tanımları", paths: []string{"/etc/systemd/system"}},
		{Name: "cron", Label: "Zamanlanmış görevler", paths: []string{"/etc/crontab", "/etc/cron.d", "/etc/cron.daily", "/etc/cron.hourly", "/etc/cron.weekly", "/etc/cron.monthly", "/var/spool/cron"}},
		{Name: "network", Label: "Ağ ve güvenlik duvarı", paths: []string{"/etc/ufw", "/etc/netplan", "/etc/hosts", "/etc/hostname", "/etc/fstab"}},
		{Name: "orion", Label: "Panel ayarları", paths: []string{m.Cfg.ConfigDir}},
	}
	for i := range parts {
		var have []string
		for _, p := range parts[i].paths {
			if _, err := os.Lstat(p); err == nil {
				have = append(have, p)
			}
		}
		parts[i].paths, parts[i].Present = have, len(have) > 0
	}
	return parts
}

// ConfigParts, yedeklenen yapılandırma bölümlerini listeler.
func (m *Manager) ConfigParts() []ConfigPart { return m.configParts() }

func (m *Manager) newBackup(kind, id string, need int64) (final, tmp string, err error) {
	if final, err = m.BackupPath(kind, id); err != nil {
		return "", "", err
	}
	if err = m.ensureBackupDir(); err != nil {
		return "", "", err
	}
	if _, serr := os.Lstat(final); serr == nil {
		return "", "", opErr("bu kimlikle bir yedek zaten var")
	}
	if err = m.requireFree(need); err != nil {
		return "", "", err
	}
	return final, final + ".part", nil
}

// BackupConfig, sunucunun yapılandırma dizinlerini tek arşivde yedekler.
func (m *Manager) BackupConfig(ctx context.Context, id string) (BackupInfo, error) {
	var rel []string
	var need int64
	for _, part := range m.configParts() {
		for _, p := range part.paths {
			rel = append(rel, strings.TrimPrefix(p, "/"))
			need += dirSize(p)
		}
	}
	final, tmp, err := m.newBackup("config", id, need)
	if err != nil {
		return BackupInfo{}, err
	}
	defer os.Remove(tmp)
	args := append([]string{"--create", "--gzip", "--file", tmp, "--directory", "/", "--numeric-owner", "--"}, rel...)
	res, err := m.Run(ctx, time.Hour, "tar", args...)
	if err != nil {
		return BackupInfo{}, opErr("tar çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 && res.ExitCode != 1 {
		return BackupInfo{}, opErr("yapılandırma yedeklenemedi: %s", tail(res.Stderr, 5))
	}
	return finalize(tmp, final)
}

// RestoreConfig, yedekteki bir bölümü (nginx, ssl, php) geri yükler. Mevcut dizin yana alınır;
// servis testi başarısız olursa eski hali geri konur.
func (m *Manager) RestoreConfig(ctx context.Context, id, sum, part string) error {
	var dir string
	for _, p := range m.configParts() {
		if p.Name == part && p.Restorable {
			switch part {
			case "nginx":
				dir = m.nginxRoot()
			case "ssl":
				dir = m.Cfg.LetsEncryptDir
			case "php":
				dir = m.Cfg.PHPDir
			}
		}
	}
	if dir == "" {
		return opErr("%q bölümü panelden geri yüklenemez; arşivi indirip elle uygulayın", part)
	}
	src, err := m.BackupPath("config", id)
	if err != nil {
		return err
	}
	if err := verifyBackup(src, sum); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	staging := filepath.Join(filepath.Dir(dir), ".orion-restore-"+id)
	_ = os.RemoveAll(staging)
	if err := os.Mkdir(staging, 0o700); err != nil {
		return opErr("hazırlık dizini oluşturulamadı: %v", err)
	}
	defer os.RemoveAll(staging)
	res, err := m.Run(ctx, time.Hour, "tar", "--extract", "--gzip", "--file", src, "--directory", staging, "--numeric-owner", "--same-owner", "--same-permissions", "--", strings.TrimPrefix(dir, "/"))
	if err != nil {
		return opErr("tar çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		return opErr("yedekte %s bulunamadı veya arşiv açılamadı: %s", dir, tail(res.Stderr, 3))
	}
	return m.swapDir(dir, filepath.Join(staging, dir), func() error {
		if part == "php" {
			versions, err := m.PHPVersions(ctx)
			if err != nil {
				return err
			}
			for _, v := range versions {
				if err := m.fpmTestReload(ctx, v.Version); err != nil {
					return err
				}
			}
			return nil
		}
		return m.testAndReload(ctx)
	})
}

// swapDir, next dizinini dir'in yerine koyar; check başarısızsa eski dizine döner.
func (m *Manager) swapDir(dir, next string, check func() error) error {
	old := dir + ".orion-old-" + randomHex(4)
	had := false
	if _, err := os.Lstat(dir); err == nil {
		if err := os.Rename(dir, old); err != nil {
			return opErr("%s taşınamadı (bağlama noktası olabilir), hiçbir şey değişmedi: %v", dir, err)
		}
		had = true
	}
	back := func() {
		if had {
			_ = os.RemoveAll(dir)
			_ = os.Rename(old, dir)
		}
	}
	if err := os.Rename(next, dir); err != nil {
		back()
		return opErr("geri yüklenen dizin yerine konamadı: %v", err)
	}
	if check != nil {
		if err := check(); err != nil {
			back()
			_ = check()
			return opErr("servis testi başarısız olduğu için önceki yapılandırmaya dönüldü: %v", err)
		}
	}
	if had {
		_ = os.RemoveAll(old)
	}
	return nil
}

// backupSource, klasör yedeği için yolu doğrular.
func (m *Manager) backupSource(p string) (string, error) {
	clean, err := CleanAbs(p)
	if err != nil {
		return "", err
	}
	real, err := filepath.EvalSymlinks(clean)
	if err != nil {
		return "", opErr("dizin bulunamadı: %s", clean)
	}
	if st, err := os.Stat(real); err != nil || !st.IsDir() {
		return "", opErr("bir dizin değil: %s", clean)
	}
	if real == "/" || topLevelSystem[real] && real != "/srv" && real != "/home" && real != "/root" && real != "/opt" {
		return "", opErr("%s bütün olarak yedeklenemez; bir alt dizin seçin", real)
	}
	if withinAny(append([]string{"/proc", "/sys", "/dev", "/run", "/boot", "/usr/bin", "/usr/lib", "/usr/sbin"}, m.panelDirs()...), real) {
		return "", opErr("%s yedeklenemeyen bir sistem dizinidir", real)
	}
	if withinAny([]string{"/var/lib/mysql", "/var/lib/postgresql"}, real) {
		return "", opErr("veritabanı dosyaları kopyalanarak yedeklenmez; veritabanı yedeği alın")
	}
	return real, nil
}

// BackupPathDir, herhangi bir dizini (ör. panel dışında kurulmuş site) yedekler.
func (m *Manager) BackupPathDir(ctx context.Context, id, p string) (BackupInfo, error) {
	real, err := m.backupSource(p)
	if err != nil {
		return BackupInfo{}, err
	}
	final, tmp, err := m.newBackup("files", id, dirSize(real))
	if err != nil {
		return BackupInfo{}, err
	}
	defer os.Remove(tmp)
	args := []string{"--create", "--gzip", "--file", tmp, "--directory", real, "--one-file-system", "--numeric-owner"}
	for _, d := range m.panelDirs() { // /opt veya /home yedeklenirken panelin kendisi arşive girmez
		if within(real, d) {
			args = append(args, "--exclude=."+strings.TrimPrefix(d, real))
		}
	}
	res, err := m.Run(ctx, 6*time.Hour, "tar", append(args, ".")...)
	if err != nil {
		return BackupInfo{}, opErr("tar çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 && res.ExitCode != 1 {
		return BackupInfo{}, opErr("klasör yedeklenemedi: %s", tail(res.Stderr, 5))
	}
	return finalize(tmp, final)
}

// RestorePathDir, klasör yedeğini eski yerine koyar; sahiplik ve izinler arşivden gelir.
func (m *Manager) RestorePathDir(ctx context.Context, id, sum, p string) error {
	clean, err := CleanAbs(p)
	if err != nil {
		return err
	}
	if err := m.guard(clean, guardRemove); err != nil {
		return err
	}
	parent, err := filepath.EvalSymlinks(path.Dir(clean))
	if err != nil || parent != path.Dir(clean) {
		return opErr("%s bulunamadı veya sembolik bağlantı üzerinden erişiliyor", path.Dir(clean))
	}
	if st, err := os.Lstat(clean); err == nil && !st.IsDir() {
		return opErr("%s bir dizin değil", clean)
	}
	src, err := m.BackupPath("files", id)
	if err != nil {
		return err
	}
	if err := verifyBackup(src, sum); err != nil {
		return err
	}
	chk, err := inspectArchive(ctx, src)
	if err != nil {
		return err
	}
	if err := m.requireFreeAt(parent, chk.Bytes); err != nil {
		return err
	}
	staging := filepath.Join(parent, ".orion-restore-"+id)
	_ = os.RemoveAll(staging)
	if err := os.Mkdir(staging, 0o700); err != nil {
		return opErr("hazırlık dizini oluşturulamadı: %v", err)
	}
	defer os.RemoveAll(staging)
	data := filepath.Join(staging, "data")
	if err := os.Mkdir(data, 0o755); err != nil {
		return opErr("hazırlık dizini oluşturulamadı: %v", err)
	}
	res, err := m.Run(ctx, 6*time.Hour, "tar", "--extract", "--gzip", "--file", src, "--directory", data, "--numeric-owner", "--same-owner", "--same-permissions", "--delay-directory-restore")
	if err != nil {
		return opErr("tar çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		return opErr("arşiv açılamadı, hiçbir şey değişmedi: %s", tail(res.Stderr, 3))
	}
	return m.swapDir(clean, data, nil)
}

// ArchiveCheck, geri yüklemeden önceki denetimin sonucudur.
type ArchiveCheck struct {
	OK bool `json:"ok"`
	// Type: "archive" veya "database".
	Type    string   `json:"type"`
	Engine  string   `json:"engine,omitempty"`
	Entries int      `json:"entries"`
	Bytes   int64    `json:"bytes"`
	Sample  []string `json:"sample"`
	Free    int64    `json:"freeBytes"`
	Error   string   `json:"error,omitempty"`
}

var (
	archiveExtRe = regexp.MustCompile(`(?i)\.(tar|tar\.gz|tgz|tar\.bz2|tbz2|zip)$`)
	dumpExtRe    = regexp.MustCompile(`(?i)\.(sql|sql\.gz|dump\.sql)$`)
)

// InspectBackup, panelin aldığı bir yedeği denetler.
func (m *Manager) InspectBackup(ctx context.Context, kind, id, sum string) (ArchiveCheck, error) {
	p, err := m.BackupPath(kind, id)
	if err != nil {
		return ArchiveCheck{}, err
	}
	if err := verifyBackup(p, sum); err != nil {
		return ArchiveCheck{Type: map[bool]string{true: "database", false: "archive"}[kind == "database"], Sample: []string{}, Error: err.Error()}, nil
	}
	return m.inspect(ctx, p, kind == "database"), nil
}

// InspectFound, sunucuda bulunan bir yedek dosyasını denetler.
func (m *Manager) InspectFound(ctx context.Context, p string) (ArchiveCheck, error) {
	real, err := m.foundBackup(p)
	if err != nil {
		return ArchiveCheck{}, err
	}
	return m.inspect(ctx, real, dumpExtRe.MatchString(real)), nil
}

func (m *Manager) inspect(ctx context.Context, p string, db bool) ArchiveCheck {
	var c ArchiveCheck
	var err error
	if db {
		c, err = inspectDump(p)
	} else {
		c, err = inspectArchive(ctx, p)
	}
	if c.Sample == nil {
		c.Sample = []string{}
	}
	c.Free, _ = freeBytes(m.Cfg.BackupDir)
	c.OK = err == nil
	if err != nil {
		c.Error = err.Error()
	}
	return c
}

func inspectDump(p string) (ArchiveCheck, error) {
	c := ArchiveCheck{Type: "database"}
	f, err := os.OpenFile(p, os.O_RDONLY|syscallNoFollow, 0)
	if err != nil {
		return c, opErr("dosya açılamadı: %v", err)
	}
	defer f.Close()
	r, err := maybeGzip(f)
	if err != nil {
		return c, err
	}
	br := bufio.NewReaderSize(r, 64<<10)
	head, _ := br.Peek(64 << 10)
	h := string(head)
	switch {
	case strings.Contains(h, "PostgreSQL database dump"):
		c.Engine = "postgres"
	case strings.Contains(h, "MySQL dump"), strings.Contains(h, "MariaDB dump"), strings.Contains(h, "phpMyAdmin"), strings.Contains(h, "ENGINE="), strings.Contains(h, "/*!40"):
		c.Engine = "mysql"
	}
	if c.Bytes, err = io.Copy(io.Discard, br); err != nil { // gzip sağlaması dosyanın sonunda denetlenir
		return c, opErr("dosya bozuk: %v", err)
	}
	if c.Bytes == 0 {
		return c, opErr("dosya boş")
	}
	return c, nil
}

func (c *ArchiveCheck) add(name, link string, linkType bool, size int64) error {
	n := strings.ReplaceAll(name, `\`, "/")
	if path.IsAbs(n) {
		return opErr("arşivde mutlak yol var: %q", name)
	}
	for _, seg := range strings.Split(n, "/") {
		if seg == ".." {
			return opErr("arşivde dizin dışına çıkan yol var: %q", name)
		}
	}
	if linkType { // sabit bağlantı arşiv köküne göredir
		if path.IsAbs(link) || strings.HasPrefix(path.Clean(link), "..") {
			return opErr("arşivde dizin dışına çıkan sabit bağlantı var: %q", name)
		}
	}
	c.Entries++
	c.Bytes += size
	if len(c.Sample) < 20 && strings.Count(strings.Trim(strings.TrimPrefix(n, "./"), "/"), "/") <= 1 && strings.Trim(n, "./") != "" {
		c.Sample = append(c.Sample, n)
	}
	return nil
}

// inspectArchive, arşivi baştan sona okur: bozukluk, güvensiz yol ve toplam boyut denetlenir.
func inspectArchive(ctx context.Context, p string) (ArchiveCheck, error) {
	c := ArchiveCheck{Type: "archive"}
	f, err := os.OpenFile(p, os.O_RDONLY|syscallNoFollow, 0)
	if err != nil {
		return c, opErr("dosya açılamadı: %v", err)
	}
	defer f.Close()
	if strings.HasSuffix(strings.ToLower(p), ".zip") {
		st, err := f.Stat()
		if err != nil {
			return c, opErr("dosya okunamadı: %v", err)
		}
		zr, err := zip.NewReader(f, st.Size())
		if err != nil {
			return c, opErr("ZIP dosyası bozuk: %v", err)
		}
		for _, e := range zr.File {
			if err := c.add(e.Name, "", false, int64(e.UncompressedSize64)); err != nil {
				return c, err
			}
		}
		return c, nil
	}
	var r io.Reader
	low := strings.ToLower(p)
	if strings.HasSuffix(low, "bz2") {
		r = bzip2.NewReader(f)
	} else if r, err = maybeGzip(f); err != nil {
		return c, err
	}
	tr := tar.NewReader(r)
	for {
		if ctx.Err() != nil {
			return c, opErr("denetim zaman aşımına uğradı")
		}
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return c, opErr("arşiv bozuk: %v", err)
		}
		if err := c.add(h.Name, h.Linkname, h.Typeflag == tar.TypeLink, h.Size); err != nil {
			return c, err
		}
	}
	if _, err := io.Copy(io.Discard, r); err != nil {
		return c, opErr("arşiv bozuk: %v", err)
	}
	if c.Entries == 0 {
		return c, opErr("arşiv boş")
	}
	return c, nil
}

// FoundBackup, panel dışında alınmış bir yedek dosyasıdır.
type FoundBackup struct {
	Path string `json:"path"`
	Name string `json:"name"`
	// Type: "database" veya "archive".
	Type    string    `json:"type"`
	Size    int64     `json:"size"`
	ModTime time.Time `json:"modTime"`
	Owner   string    `json:"owner"`
	// Supported: panelden denetlenip geri yüklenebilir biçim.
	Supported bool `json:"supported"`
}

var (
	anyBackupRe  = regexp.MustCompile(`(?i)\.(sql|sql\.gz|sql\.xz|sql\.bz2|sql\.zst|dump|tar|tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz|tar\.zst|zip|7z|bak|rdb)$`)
	backupWordRe = regexp.MustCompile(`(?i)(backup|yedek|dump|bak|snapshot|arsiv|arşiv|archive)`)
	dateNameRe   = regexp.MustCompile(`20[0-9]{2}[-_.]?[01][0-9]([-_.]?[0-3][0-9])?`)
	osBackupRe   = regexp.MustCompile(`^(dpkg|apt|alternatives|passwd|shadow|group|gshadow)\b`)
)

var skipScanDirs = map[string]bool{"node_modules": true, ".git": true, ".cache": true, ".npm": true, ".nvm": true, ".cargo": true, ".rustup": true, "vendor": true, "site-packages": true, ".local": true, ".vscode-server": true, "proc": true, "sys": true}

// DiscoverBackups, yaygın yedek konumlarını tarar. Dosyalara dokunmaz, yalnızca listeler.
func (m *Manager) DiscoverBackups(ctx context.Context) ([]FoundBackup, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	roots := []string{"/var/backups", "/backup", "/backups", "/yedek", "/yedekler", "/root", "/srv", "/opt", "/mnt", "/media", "/var/www", "/var/lib/automysqlbackup", "/data"}
	if homes, err := os.ReadDir("/home"); err == nil {
		for _, h := range homes {
			roots = append(roots, filepath.Join("/home", h.Name()))
		}
	}
	return m.scanBackups(ctx, roots), nil
}

func (m *Manager) scanBackups(ctx context.Context, roots []string) []FoundBackup {
	out := []FoundBackup{}
	seen := map[string]bool{}
	for _, root := range roots {
		real, err := filepath.EvalSymlinks(root)
		if err != nil || seen[real] {
			continue
		}
		seen[real] = true
		_ = filepath.WalkDir(real, func(p string, d fs.DirEntry, err error) error {
			if ctx.Err() != nil || len(out) >= 1000 {
				return filepath.SkipAll
			}
			if err != nil {
				return nil
			}
			rel := strings.TrimPrefix(p, real)
			if d.IsDir() {
				if skipScanDirs[d.Name()] || strings.Count(rel, "/") > 5 || withinAny(m.panelDirs(), p) {
					return filepath.SkipDir
				}
				return nil
			}
			n := d.Name()
			if !d.Type().IsRegular() || !anyBackupRe.MatchString(n) || osBackupRe.MatchString(n) {
				return nil
			}
			isDump := regexp.MustCompile(`(?i)\.(sql(\.[a-z0-9]+)?|dump|rdb)$`).MatchString(n)
			// Arşivler yalnızca adı veya bulunduğu dizin yedeği çağrıştırıyorsa listelenir.
			if !isDump && !backupWordRe.MatchString(p) && !dateNameRe.MatchString(n) {
				return nil
			}
			// Uygulama kaynaklarındaki şema/migration dosyaları yedek değildir.
			if strings.HasSuffix(strings.ToLower(n), ".sql") && !backupWordRe.MatchString(p) && !dateNameRe.MatchString(n) && strings.Contains(strings.ToLower(p), "migration") {
				return nil
			}
			st, err := d.Info()
			if err != nil || st.Size() == 0 {
				return nil
			}
			b := FoundBackup{Path: p, Name: n, Type: "archive", Size: st.Size(), ModTime: st.ModTime(), Supported: archiveExtRe.MatchString(n)}
			if isDump {
				b.Type, b.Supported = "database", dumpExtRe.MatchString(n)
			}
			if uid, _, ok := statOwner(st); ok {
				b.Owner = ownerName(uid)
			}
			out = append(out, b)
			return nil
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ModTime.After(out[j].ModTime) })
	return out
}

func ownerName(uid int) string { return lookupName(uint32(uid), false) }

// foundBackup, yolun desteklenen bir yedek dosyası olduğunu ve okunmasına izin verildiğini doğrular.
func (m *Manager) foundBackup(p string) (string, error) {
	clean, err := CleanAbs(p)
	if err != nil {
		return "", err
	}
	real, err := filepath.EvalSymlinks(clean)
	if err != nil {
		return "", opErr("yedek dosyası bulunamadı: %s", clean)
	}
	if !archiveExtRe.MatchString(real) && !dumpExtRe.MatchString(real) {
		return "", opErr("desteklenmeyen yedek biçimi: %s", path.Base(real))
	}
	if st, err := os.Lstat(real); err != nil || !st.Mode().IsRegular() {
		return "", opErr("normal bir dosya değil: %s", clean)
	}
	return real, m.guard(real, guardRead)
}

// RestoreFoundDump, sunucuda bulunan SQL dökümünü seçilen veritabanına kısıtlı yetkiyle aktarır.
func (m *Manager) RestoreFoundDump(ctx context.Context, p, engine, name string) (int64, error) {
	real, err := m.foundBackup(p)
	if err != nil {
		return 0, err
	}
	if err := m.checkEngineDB(engine, name, true); err != nil {
		return 0, err
	}
	c := m.inspect(ctx, real, true)
	if !c.OK {
		return 0, opErr("%s", c.Error)
	}
	want := engine
	if want == "" {
		want = "mysql"
	}
	if c.Engine != "" && c.Engine != want {
		return 0, opErr("bu döküm %s için alınmış; seçilen veritabanı %s", c.Engine, want)
	}
	f, err := os.OpenFile(real, os.O_RDONLY|syscallNoFollow, 0)
	if err != nil {
		return 0, opErr("yedek açılamadı: %v", err)
	}
	defer f.Close()
	r, err := maybeGzip(f)
	if err != nil {
		return 0, err
	}
	if want == "postgres" {
		return c.Bytes, m.pgImport(ctx, name, r)
	}
	return c.Bytes, m.importReader(ctx, name, r)
}

// ExtractFound, arşivi yeni ve boş bir dizine açar; var olan hiçbir dosyanın üzerine yazmaz.
func (m *Manager) ExtractFound(ctx context.Context, p, to string) (ArchiveCheck, error) {
	real, err := m.foundBackup(p)
	if err != nil {
		return ArchiveCheck{}, err
	}
	dst, err := CleanAbs(to)
	if err != nil {
		return ArchiveCheck{}, err
	}
	parent, err := filepath.EvalSymlinks(path.Dir(dst))
	if err != nil {
		return ArchiveCheck{}, opErr("üst dizin bulunamadı: %s", path.Dir(dst))
	}
	dst = path.Join(parent, path.Base(dst))
	if err := m.guard(dst, guardCreate); err != nil {
		return ArchiveCheck{}, err
	}
	if within("/etc", dst) {
		return ArchiveCheck{}, opErr("arşivler /etc altına açılmaz; başka bir dizin seçin")
	}
	if _, err := os.Lstat(dst); err == nil {
		return ArchiveCheck{}, opErr("%s zaten var; yeni bir klasör adı yazın", dst)
	}
	c := m.inspect(ctx, real, false)
	if !c.OK {
		return c, opErr("%s", c.Error)
	}
	if err := m.requireFreeAt(parent, c.Bytes); err != nil {
		return c, err
	}
	if err := os.Mkdir(dst, 0o700); err != nil {
		return c, opErr("klasör oluşturulamadı: %v", err)
	}
	fail := func(err error) (ArchiveCheck, error) {
		_ = os.RemoveAll(dst)
		return c, err
	}
	if strings.HasSuffix(strings.ToLower(real), ".zip") {
		f, err := os.OpenFile(real, os.O_RDONLY|syscallNoFollow, 0)
		if err != nil {
			return fail(opErr("arşiv açılamadı: %v", err))
		}
		defer f.Close()
		st, err := f.Stat()
		if err != nil {
			return fail(opErr("arşiv okunamadı: %v", err))
		}
		if _, _, err := extractZip(f, st.Size(), dst, false); err != nil {
			return fail(opErr("arşiv açılamadı: %v", err))
		}
		return c, nil
	}
	res, err := m.Run(ctx, 6*time.Hour, "tar", "--extract", "--file", real, "--directory", dst, "--no-same-owner", "--no-same-permissions", "--delay-directory-restore")
	if err != nil {
		return fail(opErr("tar çalıştırılamadı: %v", err))
	}
	if res.ExitCode != 0 {
		return fail(opErr("arşiv açılamadı: %s", tail(res.Stderr, 3)))
	}
	return c, nil
}

// PathStat, bir yolun var olup olmadığını bildirir.
type PathStat struct {
	Exists bool   `json:"exists"`
	Dir    bool   `json:"dir"`
	Path   string `json:"path"`
}

func (m *Manager) StatPath(p string) (PathStat, error) {
	clean, err := CleanAbs(p)
	if err != nil {
		return PathStat{}, err
	}
	st, err := os.Stat(clean)
	if os.IsNotExist(err) {
		return PathStat{Path: clean}, nil
	}
	if err != nil {
		return PathStat{}, opErr("yol okunamadı: %v", err)
	}
	return PathStat{Exists: true, Dir: st.IsDir(), Path: clean}, nil
}
