package hosting

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"orion/agent/internal/execx"
)

// HelperArg, agent ikili dosyasının ayrıcalıksız yardımcı modunu seçen ilk argümandır.
const HelperArg = "__orion_extract"

var fileNameRe = regexp.MustCompile(`^[^/\x00-\x1f\x7f]{1,255}$`)

const (
	maxExtractBytes   = 4 << 30 // 4 GiB
	maxExtractEntries = 200000
)

// UploadParams, site.upload parametreleridir.
type UploadParams struct {
	Name     string `json:"name"`
	RootPath string `json:"rootPath"`
	// Dest: dosyaların yazılacağı mutlak dizin (site kökü altında).
	Dest string `json:"dest"`
	// Source: API'nin UploadDir altına bıraktığı geçici dosya.
	Source string `json:"source"`
	// Kind: "zip" (arşivi aç) veya "file" (dosyayı olduğu gibi kopyala).
	Kind string `json:"kind"`
	// FileName: Kind=file için hedef dosya adı.
	FileName string `json:"fileName,omitempty"`
	// StripTop: arşivdeki tek üst klasörü atla (ör. proje-main/...).
	StripTop bool `json:"stripTop"`
}

// UploadResult, yükleme sonucudur.
type UploadResult struct {
	Files int   `json:"files"`
	Bytes int64 `json:"bytes"`
}

// Upload, yüklenen dosyayı site kullanıcısı kimliğiyle çalışan yardımcı süreçte açar/kopyalar.
// Agent (root) yalnızca kaynak dosyayı açar ve tanımlayıcıyı aktarır; hedefe hiçbir zaman root olarak yazılmaz.
func (m *Manager) Upload(ctx context.Context, p UploadParams) (UploadResult, error) {
	defer func() {
		if CleanUnder(m.Cfg.UploadDir, p.Source) == nil {
			_ = os.Remove(p.Source)
		}
	}()
	if !ValidHostname(p.Name) {
		return UploadResult{}, opErr("geçersiz alan adı: %q", p.Name)
	}
	if _, err := RootFor(m.Cfg.SiteRoots, p.Name, p.RootPath); err != nil {
		return UploadResult{}, opErr("%v", err)
	}
	if err := CleanUnder(p.RootPath, p.Dest); err != nil {
		return UploadResult{}, opErr("hedef dizin: %v", err)
	}
	rel, _ := filepath.Rel(p.RootPath, p.Dest)
	switch strings.SplitN(rel, "/", 2)[0] {
	case ".", "logs":
		return UploadResult{}, opErr("dosyalar site kökü veya logs dizinine yüklenemez; bir alt klasör seçin")
	}
	if err := CleanUnder(m.Cfg.UploadDir, p.Source); err != nil || p.Source == m.Cfg.UploadDir {
		return UploadResult{}, opErr("geçersiz kaynak dosya")
	}
	switch p.Kind {
	case "zip":
	case "file":
		if !fileNameRe.MatchString(p.FileName) || p.FileName == "." || p.FileName == ".." {
			return UploadResult{}, opErr("geçersiz dosya adı: %q", p.FileName)
		}
	default:
		return UploadResult{}, opErr("geçersiz yükleme türü: %q", p.Kind)
	}
	st, err := os.Lstat(p.Source)
	if err != nil || !st.Mode().IsRegular() {
		return UploadResult{}, opErr("yüklenen dosya bulunamadı")
	}
	src, err := os.OpenFile(p.Source, os.O_RDONLY|syscallNoFollow, 0)
	if err != nil {
		return UploadResult{}, opErr("yüklenen dosya açılamadı: %v", err)
	}
	defer src.Close()

	id, err := func() (SiteIdentity, error) {
		m.mu.Lock()
		defer m.mu.Unlock()
		id, err := m.Identity(ctx, p.Name, p.RootPath)
		if err != nil {
			return id, err
		}
		if err := m.siteLayout(p.RootPath, id); err != nil {
			return id, err
		}
		return id, mkdirAllAs(p.RootPath, p.Dest, id)
	}()
	if err != nil {
		return UploadResult{}, err
	}
	self, err := os.Executable()
	if err != nil {
		return UploadResult{}, opErr("agent yolu bulunamadı: %v", err)
	}
	strip := "0"
	if p.StripTop {
		strip = "1"
	}
	var out strings.Builder
	code, err := execx.RunAs(ctx, execx.RunAsOptions{
		Exe:        self,
		Args:       []string{HelperArg, p.Kind, p.Dest, p.FileName, strip, strconv.FormatInt(st.Size(), 10)},
		Dir:        p.Dest,
		Env:        []string{"PATH=/usr/bin:/bin", "LANG=C.UTF-8"},
		As:         execx.Identity{UID: id.UID, GID: id.GID},
		Timeout:    30 * time.Minute,
		Output:     &out,
		ExtraFiles: []*os.File{src},
	})
	if err != nil {
		return UploadResult{}, opErr("dosyalar açılamadı: %v", err)
	}
	text := strings.TrimSpace(out.String())
	if code != 0 {
		return UploadResult{}, opErr("%s", strings.TrimPrefix(text, "HATA: "))
	}
	var r UploadResult
	if _, err := fmt.Sscanf(lastLine(text), "OK %d %d", &r.Files, &r.Bytes); err != nil {
		return UploadResult{}, opErr("yardımcı süreçten beklenmeyen yanıt: %s", text)
	}
	return r, nil
}

func lastLine(s string) string {
	if i := strings.LastIndex(s, "\n"); i >= 0 {
		return s[i+1:]
	}
	return s
}

// RunHelper, ayrıcalıksız yardımcı süreçtir (site kullanıcısı olarak çalışır).
// Argümanlar: <kind> <dest> <fileName> <strip> <size>; kaynak dosya tanımlayıcı 3'tedir.
func RunHelper(args []string) int {
	fail := func(format string, a ...any) int {
		fmt.Printf("HATA: "+format+"\n", a...)
		return 1
	}
	if os.Geteuid() == 0 {
		return fail("yardımcı süreç root olarak çalıştırılamaz")
	}
	if len(args) != 5 {
		return fail("geçersiz argümanlar")
	}
	kind, dest, fileName, strip := args[0], args[1], args[2], args[3] == "1"
	size, err := strconv.ParseInt(args[4], 10, 64)
	if err != nil || size < 0 {
		return fail("geçersiz boyut")
	}
	src := os.NewFile(3, "upload")
	if src == nil {
		return fail("kaynak dosya yok")
	}
	switch kind {
	case "file":
		n, err := writeFileNoFollow(filepath.Join(dest, fileName), src, 0o644)
		if err != nil {
			return fail("%v", err)
		}
		fmt.Printf("OK 1 %d\n", n)
		return 0
	case "zip":
		files, total, err := extractZip(src, size, dest, strip)
		if err != nil {
			return fail("%v", err)
		}
		fmt.Printf("OK %d %d\n", files, total)
		return 0
	}
	return fail("geçersiz tür")
}

func writeFileNoFollow(p string, r io.Reader, mode os.FileMode) (int64, error) {
	if st, err := os.Lstat(p); err == nil && !st.Mode().IsRegular() {
		return 0, fmt.Errorf("%s normal bir dosya değil; üzerine yazılmadı", filepath.Base(p))
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_TRUNC|os.O_WRONLY|syscallNoFollow, mode)
	if err != nil {
		return 0, fmt.Errorf("%s yazılamadı: %v", filepath.Base(p), err)
	}
	n, err := io.Copy(f, io.LimitReader(r, maxExtractBytes+1))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if n > maxExtractBytes {
		return n, errors.New("dosya çok büyük")
	}
	return n, err
}

// zipEntryPath, arşiv girdisini güvenli göreli yola çevirir (zip-slip koruması).
func zipEntryPath(name string, stripPrefix string) (string, bool, error) {
	name = strings.ReplaceAll(name, `\`, "/")
	if strings.HasPrefix(name, "/") || strings.ContainsAny(name, "\x00") {
		return "", false, fmt.Errorf("arşivde güvensiz yol: %q", name)
	}
	isDir := strings.HasSuffix(name, "/")
	clean := filepath.Clean(name)
	if clean == ".." || strings.HasPrefix(clean, "../") || filepath.IsAbs(clean) {
		return "", false, fmt.Errorf("arşivde güvensiz yol: %q", name)
	}
	for _, seg := range strings.Split(clean, "/") {
		if seg == ".." {
			return "", false, fmt.Errorf("arşivde güvensiz yol: %q", name)
		}
	}
	if stripPrefix != "" {
		clean = strings.TrimPrefix(strings.TrimPrefix(clean, stripPrefix), "/")
	}
	return clean, isDir, nil
}

func topLevelPrefix(files []*zip.File) string {
	prefix := ""
	for _, f := range files {
		name := strings.TrimPrefix(strings.ReplaceAll(f.Name, `\`, "/"), "./")
		if strings.HasPrefix(name, "__MACOSX/") {
			continue
		}
		top, rest, found := strings.Cut(name, "/")
		if !found || (rest == "" && !strings.HasSuffix(name, "/")) {
			return "" // kökte dosya var
		}
		if prefix == "" {
			prefix = top
		} else if prefix != top {
			return ""
		}
	}
	return prefix
}

func extractZip(src *os.File, size int64, dest string, strip bool) (int, int64, error) {
	zr, err := zip.NewReader(src, size)
	if err != nil {
		return 0, 0, fmt.Errorf("geçerli bir ZIP dosyası değil: %v", err)
	}
	if len(zr.File) > maxExtractEntries {
		return 0, 0, fmt.Errorf("arşivde çok fazla dosya var (en fazla %d)", maxExtractEntries)
	}
	prefix := ""
	if strip {
		prefix = topLevelPrefix(zr.File)
	}
	var total int64
	files := 0
	for _, f := range zr.File {
		if strings.HasPrefix(strings.ReplaceAll(f.Name, `\`, "/"), "__MACOSX/") {
			continue
		}
		rel, isDir, err := zipEntryPath(f.Name, prefix)
		if err != nil {
			return files, total, err
		}
		if rel == "." || rel == "" {
			continue
		}
		mode := f.Mode()
		if mode&os.ModeSymlink != 0 {
			return files, total, fmt.Errorf("arşivde sembolik bağlantı var (%s); güvenlik nedeniyle desteklenmiyor", f.Name)
		}
		target := filepath.Join(dest, rel)
		if err := mkdirNoFollow(dest, filepath.Dir(target)); err != nil {
			return files, total, err
		}
		if isDir || mode.IsDir() {
			if err := mkdirNoFollow(dest, target); err != nil {
				return files, total, err
			}
			continue
		}
		if !mode.IsRegular() {
			continue
		}
		if total+int64(f.UncompressedSize64) > maxExtractBytes {
			return files, total, errors.New("arşivin açılmış boyutu çok büyük (en fazla 4 GB)")
		}
		rc, err := f.Open()
		if err != nil {
			return files, total, fmt.Errorf("%s okunamadı: %v", f.Name, err)
		}
		perm := os.FileMode(0o644)
		if mode&0o111 != 0 {
			perm = 0o755
		}
		n, err := writeFileNoFollow(target, io.LimitReader(rc, maxExtractBytes-total+1), perm)
		_ = rc.Close()
		if err != nil {
			return files, total, err
		}
		total += n
		if total > maxExtractBytes {
			return files, total, errors.New("arşivin açılmış boyutu çok büyük (en fazla 4 GB)")
		}
		files++
	}
	return files, total, nil
}

// mkdirNoFollow, base altındaki dizini sembolik bağlantıları izlemeden oluşturur.
func mkdirNoFollow(base, dir string) error {
	rel, err := filepath.Rel(base, dir)
	if err != nil || strings.HasPrefix(rel, "..") {
		return fmt.Errorf("güvensiz yol: %s", dir)
	}
	if rel == "." {
		return nil
	}
	cur := base
	for _, seg := range strings.Split(rel, "/") {
		cur = filepath.Join(cur, seg)
		st, err := os.Lstat(cur)
		switch {
		case err == nil && st.IsDir():
		case err == nil:
			return fmt.Errorf("%s bir dizin değil", strings.TrimPrefix(cur, base+"/"))
		case os.IsNotExist(err):
			if err := os.Mkdir(cur, 0o755); err != nil {
				return err
			}
		default:
			return err
		}
	}
	return nil
}
