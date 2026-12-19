//go:build linux

package hosting

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"syscall"
)

const (
	tailBudget   = 16 << 20 // geçmiş okumada en fazla bu kadar bayt geriye bakılır
	followBudget = 2 << 20  // canlı takipte tek seferde en fazla
)

// ReadSiteLog, site log dosyasını kök yetkisiyle ama yalnızca sabit bir yoldan okur.
// logs dizini root'a aittir; dosya sembolik bağlantıysa açılmaz (O_NOFOLLOW).
func (m *Manager) ReadSiteLog(name, rootPath string, q SiteLogQuery) (SiteLogResult, error) {
	if !ValidHostname(name) {
		return SiteLogResult{}, opErr("geçersiz alan adı: %q", name)
	}
	if _, err := RootFor(m.Cfg.SiteRoots, name, rootPath); err != nil {
		return SiteLogResult{}, opErr("%v", err)
	}
	fileName, ok := SiteLogFiles[q.File]
	if !ok {
		return SiteLogResult{}, opErr("geçersiz log dosyası: %q", q.File)
	}
	if q.Lines <= 0 || q.Lines > 5000 {
		q.Lines = 500
	}
	if len(q.Grep) > 200 {
		return SiteLogResult{}, opErr("arama metni çok uzun")
	}
	logDir := filepath.Join(rootPath, "logs")
	if fi, err := os.Lstat(logDir); err != nil || !fi.IsDir() {
		return SiteLogResult{Lines: []SiteLogLine{}}, nil
	}
	f, err := os.OpenFile(filepath.Join(logDir, fileName), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		if os.IsNotExist(err) {
			return SiteLogResult{Lines: []SiteLogLine{}}, nil
		}
		return SiteLogResult{}, opErr("log dosyası açılamadı: %v", err)
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return SiteLogResult{}, opErr("log dosyası normal bir dosya değil")
	}
	var inode uint64
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		inode = st.Ino
	}
	size := fi.Size()
	out := SiteLogResult{Lines: []SiteLogLine{}, Inode: inode, Size: size, Exists: true}

	var start int64
	follow := q.Offset > 0 && q.Inode == inode && q.Offset <= size
	if q.Offset > 0 && !follow {
		out.Rotated = true // dosya döndürülmüş veya kısaltılmış: baştan (son kısım) okunur
	}
	budget := int64(tailBudget)
	if follow {
		start = q.Offset
		budget = followBudget
	} else if size > budget {
		start = size - budget
		out.Truncated = true
	}
	end := size
	if end-start > budget {
		end = start + budget
	}
	buf := make([]byte, end-start)
	n, err := f.ReadAt(buf, start)
	if err != nil && err != io.EOF {
		return SiteLogResult{}, opErr("log okunamadı: %v", err)
	}
	buf = buf[:n]
	// Yarım kalan son satır bir sonraki okumaya bırakılır.
	if i := bytes.LastIndexByte(buf, '\n'); i >= 0 {
		buf = buf[:i+1]
	} else {
		buf = buf[:0]
	}
	out.Offset = start + int64(len(buf))
	if !follow && start > 0 {
		// Geriye doğru okumada ilk satır yarım olabilir.
		if i := bytes.IndexByte(buf, '\n'); i >= 0 {
			buf = buf[i+1:]
		}
	}
	out.Lines = FilterLogLines(q.File, buf, q)
	if len(out.Lines) > q.Lines {
		out.Lines = out.Lines[len(out.Lines)-q.Lines:]
		out.Truncated = true
	}
	return out, nil
}
