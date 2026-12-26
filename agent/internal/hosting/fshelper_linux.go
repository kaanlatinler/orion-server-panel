//go:build linux

package hosting

import (
	"archive/zip"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/user"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"golang.org/x/sys/unix"
)

// RunFSHelper, dosya yöneticisi yardımcısıdır. Site kullanıcısı olarak çalışır.
// Argüman: <rootPath>; istek stdin'den JSON okunur, yanıt stdout'a tek satır JSON yazılır.
func RunFSHelper(args []string) int {
	reply := func(v any, err error) int {
		enc := json.NewEncoder(os.Stdout)
		if err != nil {
			_ = enc.Encode(map[string]any{"ok": false, "error": fsErrText(err)})
			return 1
		}
		_ = enc.Encode(map[string]any{"ok": true, "result": v})
		return 0
	}
	if os.Geteuid() == 0 {
		return reply(nil, errors.New("yardımcı süreç root olarak çalıştırılamaz"))
	}
	if len(args) != 1 || !filepath.IsAbs(args[0]) {
		return reply(nil, errors.New("geçersiz argümanlar"))
	}
	unix.Umask(0o022)
	var req FSRequest
	dec := json.NewDecoder(io.LimitReader(os.Stdin, MaxEditBytes*2+65536))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		return reply(nil, fmt.Errorf("geçersiz istek: %v", err))
	}
	if err := req.validate(); err != nil {
		return reply(nil, err)
	}
	root, err := os.OpenRoot(args[0])
	if err != nil {
		return reply(nil, err)
	}
	defer root.Close()
	h := &fsHelper{root: root, base: args[0]}
	switch req.Action {
	case "list":
		return reply(h.list(req.Path))
	case "read":
		return reply(h.read(req.Path))
	case "write":
		return reply(h.write(req.Path, *req.Content, req.Create))
	case "mkdir":
		return reply(h.mkdir(req.Path))
	case "delete":
		return reply(h.delete(req.Paths))
	case "rename":
		return reply(h.rename(req.Path, req.To))
	case "zip":
		return reply(h.zip(req.Paths, req.To))
	case "unzip":
		return reply(h.unzip(req.Path, req.To))
	case "download":
		return reply(h.download(req.Path))
	}
	return reply(nil, errors.New("geçersiz işlem"))
}

type fsHelper struct {
	root *os.Root
	base string
}

// fsErrText, sistem hatalarını kullanıcıya anlaşılır Türkçe mesaja çevirir.
func fsErrText(err error) string {
	var pe *fs.PathError
	name := ""
	if errors.As(err, &pe) {
		name = pe.Path
	}
	var le *os.LinkError
	if errors.As(err, &le) {
		name = le.Old
	}
	if name != "" {
		name = " (" + name + ")"
	}
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "dosya veya dizin bulunamadı" + name
	case errors.Is(err, fs.ErrExist):
		return "aynı adda bir dosya veya dizin zaten var" + name
	case errors.Is(err, fs.ErrPermission), errors.Is(err, syscall.EROFS):
		return "bu konumda izin yok" + name + ". Site kök dizini ve logs dizini salt okunurdur; dosyaları public_html veya app gibi bir alt dizinde yönetin"
	case errors.Is(err, syscall.ENOTDIR):
		return "bir dizin değil" + name
	case errors.Is(err, syscall.EISDIR):
		return "bir dizin" + name
	case errors.Is(err, syscall.ENOTEMPTY):
		return "dizin boş değil" + name
	case errors.Is(err, syscall.ENOSPC):
		return "diskte yer kalmadı"
	case strings.Contains(err.Error(), "path escapes from parent"):
		return "yol site dizininin dışına çıkıyor (sembolik bağlantı)" + name
	}
	var oe *OpError
	if errors.As(err, &oe) {
		return oe.Msg
	}
	return err.Error()
}

var (
	nameCacheMu sync.Mutex
	nameCacheAt time.Time
	nameCache   = map[string]string{}
)

func lookupName(id uint32, group bool) string {
	key := fmt.Sprintf("%v:%d", group, id)
	nameCacheMu.Lock()
	defer nameCacheMu.Unlock()
	if time.Since(nameCacheAt) > 30*time.Second { // agent uzun süre çalışır; yeni kullanıcılar görünmeli
		nameCache, nameCacheAt = map[string]string{}, time.Now()
	}
	if v, ok := nameCache[key]; ok {
		return v
	}
	s := strconv.FormatUint(uint64(id), 10)
	if group {
		if g, err := user.LookupGroupId(s); err == nil {
			s = g.Name
		}
	} else if u, err := user.LookupId(s); err == nil {
		s = u.Username
	}
	nameCache[key] = s
	return s
}

func entryOf(name string, st fs.FileInfo) FSEntry {
	e := FSEntry{Name: name, Size: st.Size(), Mode: st.Mode().String(), Octal: fmt.Sprintf("%04o", st.Mode().Perm()), ModTime: st.ModTime()}
	switch {
	case st.Mode()&fs.ModeSymlink != 0:
		e.Type = "symlink"
	case st.IsDir():
		e.Type = "dir"
		e.Size = 0
	case st.Mode().IsRegular():
		e.Type = "file"
	default:
		e.Type = "other"
	}
	if sys, ok := st.Sys().(*syscall.Stat_t); ok {
		e.Owner = lookupName(sys.Uid, false)
		e.Group = lookupName(sys.Gid, true)
	}
	return e
}

func (h *fsHelper) openDir(rel string) (*os.File, error) {
	st, err := h.root.Lstat(rel)
	if err != nil {
		return nil, err
	}
	if !st.IsDir() {
		return nil, &fs.PathError{Op: "open", Path: rel, Err: syscall.ENOTDIR}
	}
	return h.root.Open(rel)
}

func (h *fsHelper) list(rel string) (FSList, error) {
	d, err := h.openDir(rel)
	if err != nil {
		return FSList{}, err
	}
	defer d.Close()
	names, err := d.Readdirnames(-1)
	if err != nil {
		return FSList{}, err
	}
	out := FSList{Path: rel, Entries: []FSEntry{}}
	sort.Strings(names)
	if len(names) > maxListItems {
		names, out.Truncated = names[:maxListItems], true
	}
	for _, n := range names {
		st, err := h.root.Lstat(path.Join(rel, n))
		if err != nil {
			continue
		}
		e := entryOf(n, st)
		if e.Type == "symlink" {
			if t, err := readlinkAt(d, n); err == nil {
				e.Target = t
			}
		}
		out.Entries = append(out.Entries, e)
	}
	sort.SliceStable(out.Entries, func(i, j int) bool {
		di, dj := out.Entries[i].Type == "dir", out.Entries[j].Type == "dir"
		if di != dj {
			return di
		}
		return strings.ToLower(out.Entries[i].Name) < strings.ToLower(out.Entries[j].Name)
	})
	out.Writable = unix.Faccessat(int(d.Fd()), ".", unix.W_OK, unix.AT_EACCESS) == nil
	return out, nil
}

func readlinkAt(dir *os.File, name string) (string, error) {
	buf := make([]byte, 4096)
	n, err := unix.Readlinkat(int(dir.Fd()), name, buf)
	if err != nil {
		return "", err
	}
	return string(buf[:n]), nil
}

func (h *fsHelper) read(rel string) (FSFile, error) {
	st, err := h.root.Lstat(rel)
	if err != nil {
		return FSFile{}, err
	}
	if !st.Mode().IsRegular() {
		return FSFile{}, opErr("yalnızca normal dosyalar açılabilir")
	}
	out := FSFile{Path: rel, Size: st.Size(), Mode: st.Mode().String(), ModTime: st.ModTime()}
	if st.Size() > MaxEditBytes {
		out.TooBig = true
		return out, nil
	}
	f, err := h.root.Open(rel)
	if err != nil {
		return FSFile{}, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, MaxEditBytes+1))
	if err != nil {
		return FSFile{}, err
	}
	if len(data) > MaxEditBytes {
		out.TooBig = true
		return out, nil
	}
	if !utf8.Valid(data) || strings.ContainsRune(string(data), 0) {
		out.Binary = true
		return out, nil
	}
	out.Content = string(data)
	return out, nil
}

func randName(prefix string) string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return prefix + hex.EncodeToString(b)
}

// write, dosyayı aynı dizinde geçici dosyaya yazıp atomik olarak yerine taşır.
func (h *fsHelper) write(rel, content string, create bool) (FSResult, error) {
	dirRel, base := path.Dir(rel), path.Base(rel)
	if !fileNameRe.MatchString(base) {
		return FSResult{}, opErr("geçersiz dosya adı")
	}
	mode := fs.FileMode(0o644)
	if st, err := h.root.Lstat(rel); err == nil {
		if create {
			return FSResult{}, &fs.PathError{Op: "create", Path: rel, Err: fs.ErrExist}
		}
		if !st.Mode().IsRegular() {
			return FSResult{}, opErr("normal bir dosya değil; üzerine yazılmadı")
		}
		mode = st.Mode().Perm()
	} else if !errors.Is(err, fs.ErrNotExist) {
		return FSResult{}, err
	}
	dir, err := h.openDir(dirRel)
	if err != nil {
		return FSResult{}, err
	}
	defer dir.Close()
	tmpName := randName(".orion-edit-")
	tmpRel := path.Join(dirRel, tmpName)
	f, err := h.root.OpenFile(tmpRel, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if err != nil {
		var pe *fs.PathError
		if errors.As(err, &pe) {
			pe.Path = rel
		}
		return FSResult{}, err
	}
	_, werr := io.WriteString(f, content)
	if werr == nil {
		werr = f.Sync()
	}
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	if werr == nil {
		// umask nedeniyle daralan izinleri eski dosyanınkiyle eşitle (başarısızsa varsayılan kalır).
		_ = unix.Fchmodat(int(dir.Fd()), tmpName, uint32(mode), 0)
		flags := 0
		if create {
			flags = unix.RENAME_NOREPLACE
		}
		werr = unix.Renameat2(int(dir.Fd()), tmpName, int(dir.Fd()), base, uint(flags))
	}
	if werr != nil {
		_ = h.root.Remove(tmpRel)
		if errors.Is(werr, syscall.EEXIST) {
			return FSResult{}, &fs.PathError{Op: "create", Path: rel, Err: fs.ErrExist}
		}
		return FSResult{}, werr
	}
	return FSResult{OK: true, Bytes: int64(len(content)), Path: rel}, nil
}

func (h *fsHelper) mkdir(rel string) (FSResult, error) {
	if !fileNameRe.MatchString(path.Base(rel)) {
		return FSResult{}, opErr("geçersiz klasör adı")
	}
	if err := h.root.Mkdir(rel, 0o755); err != nil {
		return FSResult{}, err
	}
	return FSResult{OK: true, Path: rel}, nil
}

func (h *fsHelper) delete(paths []string) (FSResult, error) {
	count := 0
	for _, p := range paths {
		if err := h.removeAll(p, &count); err != nil {
			return FSResult{OK: false, Count: count}, err
		}
	}
	return FSResult{OK: true, Count: count}, nil
}

func (h *fsHelper) removeAll(rel string, count *int) error {
	st, err := h.root.Lstat(rel)
	if err != nil {
		return err
	}
	if st.IsDir() {
		d, err := h.root.Open(rel)
		if err != nil {
			return err
		}
		names, err := d.Readdirnames(-1)
		d.Close()
		if err != nil {
			return err
		}
		for _, n := range names {
			if err := h.removeAll(path.Join(rel, n), count); err != nil {
				return err
			}
		}
	}
	*count++
	if *count > maxDeleteItem {
		return opErr("tek seferde en fazla %d öğe silinebilir", maxDeleteItem)
	}
	return h.root.Remove(rel)
}

func (h *fsHelper) rename(from, to string) (FSResult, error) {
	if to == from {
		return FSResult{OK: true, Path: to}, nil
	}
	if strings.HasPrefix(to+"/", from+"/") {
		return FSResult{}, opErr("bir dizin kendi içine taşınamaz")
	}
	if !fileNameRe.MatchString(path.Base(to)) {
		return FSResult{}, opErr("geçersiz ad")
	}
	if _, err := h.root.Lstat(from); err != nil {
		return FSResult{}, err
	}
	src, err := h.openDir(path.Dir(from))
	if err != nil {
		return FSResult{}, err
	}
	defer src.Close()
	dst, err := h.openDir(path.Dir(to))
	if err != nil {
		return FSResult{}, err
	}
	defer dst.Close()
	if err := unix.Renameat2(int(src.Fd()), path.Base(from), int(dst.Fd()), path.Base(to), unix.RENAME_NOREPLACE); err != nil {
		if errors.Is(err, syscall.EEXIST) {
			return FSResult{}, &fs.PathError{Op: "rename", Path: to, Err: fs.ErrExist}
		}
		return FSResult{}, &fs.PathError{Op: "rename", Path: from, Err: err}
	}
	return FSResult{OK: true, Path: to}, nil
}

// writeZip, verilen öğeleri (dizinler özyinelemeli) ZIP olarak w'ye yazar. Sembolik bağlantılar atlanır.
func (h *fsHelper) writeZip(w io.Writer, paths []string, skip string) (int, int64, error) {
	zw := zip.NewWriter(w)
	files := 0
	var total int64
	var add func(rel, name string) error
	add = func(rel, name string) error {
		if rel == skip {
			return nil
		}
		st, err := h.root.Lstat(rel)
		if err != nil {
			return err
		}
		switch {
		case st.IsDir():
			if name != "" {
				hdr := &zip.FileHeader{Name: name + "/", Modified: st.ModTime()}
				hdr.SetMode(st.Mode())
				if _, err := zw.CreateHeader(hdr); err != nil {
					return err
				}
			}
			d, err := h.root.Open(rel)
			if err != nil {
				return err
			}
			names, err := d.Readdirnames(-1)
			d.Close()
			if err != nil {
				return err
			}
			sort.Strings(names)
			for _, n := range names {
				if strings.HasPrefix(n, ".orion-") {
					continue
				}
				child := n
				if name != "" {
					child = name + "/" + n
				}
				if err := add(path.Join(rel, n), child); err != nil {
					return err
				}
			}
		case st.Mode().IsRegular():
			files++
			if files > maxExtractEntries {
				return opErr("arşive en fazla %d dosya eklenebilir", maxExtractEntries)
			}
			total += st.Size()
			if total > maxExtractBytes {
				return opErr("arşiv boyutu çok büyük (en fazla 4 GB)")
			}
			hdr, err := zip.FileInfoHeader(st)
			if err != nil {
				return err
			}
			hdr.Name, hdr.Method = name, zip.Deflate
			zf, err := zw.CreateHeader(hdr)
			if err != nil {
				return err
			}
			f, err := h.root.Open(rel)
			if err != nil {
				return err
			}
			_, err = io.Copy(zf, f)
			f.Close()
			if err != nil {
				return err
			}
		}
		return nil
	}
	for _, p := range paths {
		name := path.Base(p)
		if p == "." {
			name = ""
		}
		if err := add(p, name); err != nil {
			return files, total, err
		}
	}
	return files, total, zw.Close()
}

func (h *fsHelper) zip(paths []string, to string) (FSResult, error) {
	if !strings.HasSuffix(strings.ToLower(to), ".zip") {
		to += ".zip"
	}
	if _, err := h.root.Lstat(to); err == nil {
		return FSResult{}, &fs.PathError{Op: "zip", Path: to, Err: fs.ErrExist}
	}
	dir, err := h.openDir(path.Dir(to))
	if err != nil {
		return FSResult{}, err
	}
	defer dir.Close()
	tmpName := randName(".orion-zip-")
	tmpRel := path.Join(path.Dir(to), tmpName)
	f, err := h.root.OpenFile(tmpRel, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		var pe *fs.PathError
		if errors.As(err, &pe) {
			pe.Path = to
		}
		return FSResult{}, err
	}
	files, total, zerr := h.writeZip(f, paths, tmpRel)
	if cerr := f.Close(); zerr == nil {
		zerr = cerr
	}
	if zerr == nil {
		zerr = unix.Renameat2(int(dir.Fd()), tmpName, int(dir.Fd()), path.Base(to), unix.RENAME_NOREPLACE)
	}
	if zerr != nil {
		_ = h.root.Remove(tmpRel)
		return FSResult{}, zerr
	}
	return FSResult{OK: true, Count: files, Bytes: total, Path: to}, nil
}

func (h *fsHelper) unzip(rel, to string) (FSResult, error) {
	if to == "" {
		to = path.Dir(rel)
	}
	st, err := h.root.Lstat(rel)
	if err != nil {
		return FSResult{}, err
	}
	if !st.Mode().IsRegular() {
		return FSResult{}, opErr("ZIP dosyası bulunamadı")
	}
	// Hedef dizin: bileşenlerin hiçbiri sembolik bağlantı olamaz; eksikse oluşturulur.
	if to != "." {
		cur := ""
		for _, seg := range strings.Split(to, "/") {
			cur = path.Join(cur, seg)
			s, err := h.root.Lstat(cur)
			switch {
			case err == nil && s.IsDir():
			case err == nil:
				return FSResult{}, opErr("%s bir dizin değil", cur)
			case errors.Is(err, fs.ErrNotExist):
				if err := h.root.Mkdir(cur, 0o755); err != nil {
					return FSResult{}, err
				}
			default:
				return FSResult{}, err
			}
		}
	}
	f, err := h.root.Open(rel)
	if err != nil {
		return FSResult{}, err
	}
	defer f.Close()
	files, total, err := extractZip(f, st.Size(), filepath.Join(h.base, filepath.FromSlash(to)), false)
	if err != nil {
		return FSResult{Count: files}, err
	}
	return FSResult{OK: true, Count: files, Bytes: total, Path: to}, nil
}

func (h *fsHelper) download(rel string) (FSResult, error) {
	out := os.NewFile(3, "download")
	if out == nil {
		return FSResult{}, opErr("çıkış dosyası yok")
	}
	defer out.Close()
	st, err := h.root.Lstat(rel)
	if err != nil {
		return FSResult{}, err
	}
	name := path.Base(rel)
	if rel == "." {
		name = "site"
	}
	switch {
	case st.Mode().IsRegular():
		f, err := h.root.Open(rel)
		if err != nil {
			return FSResult{}, err
		}
		defer f.Close()
		n, err := io.Copy(out, f)
		if err != nil {
			return FSResult{}, err
		}
		return FSResult{OK: true, Kind: "file", Name: name, Bytes: n}, nil
	case st.IsDir():
		cw := &countWriter{w: out}
		if _, _, err := h.writeZip(cw, []string{rel}, ""); err != nil {
			return FSResult{}, err
		}
		return FSResult{OK: true, Kind: "zip", Name: name + ".zip", Bytes: cw.n}, nil
	}
	return FSResult{}, opErr("yalnızca dosya ve dizinler indirilebilir")
}
