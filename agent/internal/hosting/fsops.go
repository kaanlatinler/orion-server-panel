package hosting

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path"
	"strings"
	"time"

	"orion/agent/internal/execx"
)

// FSHelperArg, dosya yöneticisi yardımcı modunu seçen argümandır.
// Yardımcı süreç site kullanıcısı kimliğiyle çalışır ve tüm yolları os.Root ile site köküne hapseder.
const FSHelperArg = "__orion_fs"

// Dosya yöneticisi sınırları.
const (
	MaxEditBytes  = 2 << 20 // düzenleyicide açılabilecek en büyük dosya
	maxListItems  = 5000
	maxDeleteItem = 200000
)

// FSRequest, dosya yöneticisi isteğidir. Yollar site köküne göre görelidir ("." kök).
type FSRequest struct {
	Action  string   `json:"action"`
	Path    string   `json:"path,omitempty"`
	Paths   []string `json:"paths,omitempty"`
	To      string   `json:"to,omitempty"`
	Content *string  `json:"content,omitempty"`
	Create  bool     `json:"create,omitempty"`
}

// FSEntry, dizin listesindeki bir öğedir.
type FSEntry struct {
	Name    string    `json:"name"`
	Type    string    `json:"type"` // file | dir | symlink | other
	Size    int64     `json:"size"`
	Mode    string    `json:"mode"`
	Octal   string    `json:"octal"`
	Owner   string    `json:"owner"`
	Group   string    `json:"group"`
	ModTime time.Time `json:"modTime"`
	Target  string    `json:"target,omitempty"`
	// TargetDir: sembolik bağlantı bir dizini gösteriyor.
	TargetDir bool `json:"targetDir,omitempty"`
}

// FSList, dizin listeleme sonucudur.
type FSList struct {
	Path      string    `json:"path"`
	Entries   []FSEntry `json:"entries"`
	Truncated bool      `json:"truncated"`
	Writable  bool      `json:"writable"`
}

// FSFile, okunan dosyadır.
type FSFile struct {
	Path    string    `json:"path"`
	Size    int64     `json:"size"`
	Binary  bool      `json:"binary"`
	TooBig  bool      `json:"tooBig"`
	Content string    `json:"content"`
	Mode    string    `json:"mode"`
	ModTime time.Time `json:"modTime"`
}

// FSResult, değişiklik yapan işlemlerin özetidir.
type FSResult struct {
	OK    bool   `json:"ok"`
	Count int    `json:"count,omitempty"`
	Bytes int64  `json:"bytes,omitempty"`
	Path  string `json:"path,omitempty"`
	Kind  string `json:"kind,omitempty"`
	Name  string `json:"name,omitempty"`
}

// CleanRel, kullanıcıdan gelen göreli yolu normalleştirir. Kök için "." döner.
// "..", mutlak yol ve kontrol karakterleri reddedilir.
func CleanRel(p string) (string, error) {
	if len(p) > 4096 {
		return "", opErr("yol çok uzun")
	}
	if strings.ContainsAny(p, "\x00\\") {
		return "", opErr("yol geçersiz karakter içeriyor")
	}
	for _, r := range p {
		if r < 0x20 || r == 0x7f {
			return "", opErr("yol kontrol karakteri içeremez")
		}
	}
	p = strings.TrimLeft(strings.TrimSpace(p), "/")
	if p == "" {
		return ".", nil
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return "", opErr("üst dizine (..) çıkılamaz")
		}
	}
	return path.Clean(p), nil
}

var fsActions = map[string]time.Duration{
	"list":     30 * time.Second,
	"read":     30 * time.Second,
	"write":    60 * time.Second,
	"mkdir":    30 * time.Second,
	"delete":   10 * time.Minute,
	"rename":   60 * time.Second,
	"zip":      30 * time.Minute,
	"unzip":    30 * time.Minute,
	"download": 30 * time.Minute,
}

// validate, isteği yardımcıya gitmeden önce denetler.
func (r *FSRequest) validate() error {
	if _, ok := fsActions[r.Action]; !ok {
		return opErr("geçersiz dosya işlemi: %q", r.Action)
	}
	var err error
	if r.Path, err = CleanRel(r.Path); err != nil {
		return err
	}
	if r.To != "" {
		if r.To, err = CleanRel(r.To); err != nil {
			return err
		}
	}
	if len(r.Paths) > 1000 {
		return opErr("tek seferde en fazla 1000 öğe seçilebilir")
	}
	for i, p := range r.Paths {
		if r.Paths[i], err = CleanRel(p); err != nil {
			return err
		}
	}
	mutating := map[string]bool{"write": true, "mkdir": true, "delete": true, "rename": true, "zip": true, "unzip": true}
	if mutating[r.Action] {
		targets := append([]string{}, r.Paths...)
		if r.Action != "delete" && r.Action != "zip" {
			targets = append(targets, r.Path)
		}
		if r.To != "" && r.Action != "unzip" {
			targets = append(targets, r.To)
		}
		for _, t := range targets {
			if t == "." {
				return opErr("site kök dizini üzerinde bu işlem yapılamaz")
			}
		}
		if r.To != "" {
			targets = append(targets, r.To)
		}
		for _, t := range targets {
			if t == "logs" || strings.HasPrefix(t, "logs/") {
				return opErr("logs dizini salt okunurdur")
			}
		}
	}
	if r.Action == "write" {
		if r.Content == nil {
			return opErr("içerik gerekli")
		}
		if len(*r.Content) > MaxEditBytes {
			return opErr("dosya düzenleyici en fazla %d MB içerik kaydedebilir", MaxEditBytes>>20)
		}
	} else if r.Content != nil {
		return opErr("bu işlem içerik almaz")
	}
	if (r.Action == "delete" || r.Action == "zip") && len(r.Paths) == 0 {
		return opErr("en az bir öğe seçin")
	}
	if (r.Action == "rename" || r.Action == "zip") && r.To == "" {
		return opErr("hedef yol gerekli")
	}
	return nil
}

// FS, dosya yöneticisi işlemini site kullanıcısı olarak çalışan yardımcı süreçte yürütür.
// out verilirse (indirme) yardımcı süreç içeriği 3 numaralı tanımlayıcıya yazar.
func (m *Manager) FS(ctx context.Context, name, rootPath string, req FSRequest, out *os.File) (json.RawMessage, error) {
	if !ValidHostname(name) {
		return nil, opErr("geçersiz alan adı: %q", name)
	}
	if _, err := RootFor(m.Cfg.SiteRoots, name, rootPath); err != nil {
		return nil, opErr("%v", err)
	}
	if err := req.validate(); err != nil {
		return nil, err
	}
	if st, err := os.Lstat(rootPath); err != nil || !st.IsDir() {
		return nil, opErr("site dizini bulunamadı: %s", rootPath)
	}
	id, err := func() (SiteIdentity, error) {
		m.mu.Lock()
		defer m.mu.Unlock()
		id, err := m.Identity(ctx, name, rootPath)
		if err != nil {
			return id, err
		}
		return id, m.siteLayout(rootPath, id)
	}()
	if err != nil {
		return nil, err
	}
	self, err := os.Executable()
	if err != nil {
		return nil, opErr("agent yolu bulunamadı: %v", err)
	}
	body, _ := json.Marshal(req)
	var buf limitedBuffer
	buf.max = 64 << 20
	var extra []*os.File
	if out != nil {
		extra = []*os.File{out}
	}
	code, err := execx.RunAs(ctx, execx.RunAsOptions{
		Exe:        self,
		Args:       []string{FSHelperArg, rootPath},
		Dir:        rootPath,
		Env:        []string{"PATH=/usr/bin:/bin", "LANG=C.UTF-8", "HOME=" + HomeDir(rootPath)},
		As:         execx.Identity{UID: id.UID, GID: id.GID},
		Timeout:    fsActions[req.Action],
		Output:     &buf,
		Stdin:      bytes.NewReader(body),
		ExtraFiles: extra,
	})
	if err != nil {
		return nil, opErr("dosya işlemi çalıştırılamadı: %v", err)
	}
	text := strings.TrimSpace(buf.String())
	var resp struct {
		OK     bool            `json:"ok"`
		Error  string          `json:"error"`
		Result json.RawMessage `json:"result"`
	}
	if jerr := json.Unmarshal([]byte(lastLine(text)), &resp); jerr != nil {
		return nil, opErr("dosya işlemi beklenmeyen yanıt verdi (çıkış %d): %.300s", code, text)
	}
	if !resp.OK {
		return nil, opErr("%s", resp.Error)
	}
	return resp.Result, nil
}

// Download, dosyayı (veya dizini ZIP olarak) API'nin okuyabileceği geçici bir dosyaya aktarır.
func (m *Manager) Download(ctx context.Context, name, rootPath, rel string) (map[string]any, error) {
	dir := m.Cfg.UploadDir
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, opErr("geçici dizin oluşturulamadı: %v", err)
	}
	f, err := os.CreateTemp(dir, "dl-*")
	if err != nil {
		return nil, opErr("geçici dosya oluşturulamadı: %v", err)
	}
	tmp := f.Name()
	keep := false
	defer func() {
		f.Close()
		if !keep {
			_ = os.Remove(tmp)
		}
	}()
	// Dosya, yükleme dizininin sahibine (API kullanıcısı) devredilir.
	if st, err := os.Stat(dir); err == nil {
		if uid, gid, ok := statOwner(st); ok && os.Geteuid() == 0 {
			_ = f.Chown(uid, gid)
		}
	}
	_ = f.Chmod(0o600)
	raw, err := m.FS(ctx, name, rootPath, FSRequest{Action: "download", Path: rel}, f)
	if err != nil {
		return nil, err
	}
	var r FSResult
	_ = json.Unmarshal(raw, &r)
	keep = true
	return map[string]any{"file": tmp, "name": r.Name, "kind": r.Kind, "size": r.Bytes}, nil
}

// limitedBuffer, en fazla max bayt tutan çıktı tamponudur.
type limitedBuffer struct {
	bytes.Buffer
	max int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if room := b.max - b.Len(); room < len(p) {
		if room > 0 {
			b.Buffer.Write(p[:room])
		}
		return len(p), nil
	}
	return b.Buffer.Write(p)
}

type countWriter struct {
	w io.Writer
	n int64
}

func (c *countWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}
