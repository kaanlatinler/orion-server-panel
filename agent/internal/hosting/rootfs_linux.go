//go:build linux

package hosting

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/user"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"golang.org/x/sys/unix"
)

// rootErr, sistem hatasını kullanıcı mesajına çevirir.
func rootErr(p string, err error) error {
	var oe *OpError
	switch {
	case err == nil:
		return nil
	case errors.As(err, &oe):
		return oe
	case errors.Is(err, fs.ErrNotExist):
		return opErr("bulunamadı: %s", p)
	case errors.Is(err, fs.ErrExist):
		return opErr("aynı adda bir öğe zaten var: %s", p)
	case errors.Is(err, syscall.EROFS):
		return opErr("dosya sistemi salt okunur: %s", p)
	case errors.Is(err, syscall.ENOSPC):
		return opErr("diskte yer kalmadı")
	case errors.Is(err, syscall.EBUSY):
		return opErr("kullanımda (bağlama noktası olabilir): %s", p)
	case errors.Is(err, syscall.ENOTDIR):
		return opErr("bir dizin değil: %s", p)
	case errors.Is(err, syscall.ELOOP):
		return opErr("yol işlem sırasında değişti veya sembolik bağlantı: %s", p)
	case errors.Is(err, fs.ErrPermission):
		return opErr("işletim sistemi izin vermedi (salt okunur veya değiştirilemez işaretli olabilir): %s", p)
	}
	return opErr("%s: %v", p, err)
}

// place, bir öğenin gerçek (bağlantısız) üst dizini, açık tanımlayıcısı ve adıdır. İşlemler
// /proc/self/fd/N üzerinden yapıldığından, denetimden sonra üst dizin değiştirilse bile
// işlem denetlenen dizinde kalır.
type place struct {
	fd   int
	dir  string
	base string
}

func (p place) real() string { return path.Join(p.dir, p.base) }
func (p place) at() string   { return p.child(p.base) }
func (p place) child(n string) string {
	return "/proc/self/fd/" + strconv.Itoa(p.fd) + "/" + n
}
func (p place) close() { _ = unix.Close(p.fd) }

// openDirReal, sembolik bağlantı içermeyen gerçek dizini açar.
func openDirReal(real string) (int, error) {
	how := unix.OpenHow{Flags: unix.O_PATH | unix.O_DIRECTORY | unix.O_CLOEXEC, Resolve: unix.RESOLVE_NO_SYMLINKS}
	for i := 0; ; i++ {
		fd, err := unix.Openat2(unix.AT_FDCWD, real, &how)
		if err == unix.EINTR || (err == unix.EAGAIN && i < 5) {
			continue
		}
		return fd, err
	}
}

// locate, öğenin kendisini bulur (son bileşen sembolik bağlantıysa izlenmez).
func locate(p string) (place, error) {
	if p == "/" {
		return place{}, opErr("kök dizin (/) üzerinde bu işlem yapılamaz")
	}
	dir, err := filepath.EvalSymlinks(path.Dir(p))
	if err != nil {
		return place{}, rootErr(path.Dir(p), err)
	}
	fd, err := openDirReal(dir)
	if err != nil {
		return place{}, rootErr(dir, err)
	}
	return place{fd: fd, dir: dir, base: path.Base(p)}, nil
}

// locateTarget, sembolik bağlantıyı izleyerek hedef öğeyi bulur.
func locateTarget(p string) (place, error) {
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return place{}, rootErr(p, err)
	}
	return locate(real)
}

// ownerOfDir, yeni öğelerin alacağı sahipliktir: içinde bulunduğu dizinin sahibi.
func ownerOfDir(p place) (int, int) {
	var st unix.Stat_t
	if err := unix.Fstatat(p.fd, ".", &st, 0); err != nil {
		return 0, 0
	}
	return int(st.Uid), int(st.Gid)
}

func cleanPaths(list []string) ([]string, error) {
	if len(list) == 0 {
		return nil, opErr("en az bir öğe seçin")
	}
	if len(list) > maxRootPaths {
		return nil, opErr("tek seferde en fazla %d öğe seçilebilir", maxRootPaths)
	}
	out := make([]string, 0, len(list))
	for _, p := range list {
		c, err := CleanAbs(p)
		if err != nil {
			return nil, err
		}
		if !contains(out, c) {
			out = append(out, c)
		}
	}
	return out, nil
}

// RootList, dizinin istenen sayfasını döndürür.
func (m *Manager) RootList(q RootListRequest) (RootList, error) {
	p, err := CleanAbs(q.Path)
	if err != nil {
		return RootList{}, err
	}
	if q.Limit <= 0 || q.Limit > maxRootPage {
		q.Limit = maxRootPage
	}
	if q.Offset < 0 {
		q.Offset = 0
	}
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return RootList{}, rootErr(p, err)
	}
	d, err := os.Open(real)
	if err != nil {
		return RootList{}, rootErr(p, err)
	}
	defer d.Close()
	self, err := d.Stat()
	if err != nil {
		return RootList{}, rootErr(p, err)
	}
	if !self.IsDir() {
		return RootList{}, opErr("bir dizin değil: %s", p)
	}
	des, err := d.ReadDir(maxRootDir)
	if err != nil && !errors.Is(err, io.EOF) {
		return RootList{}, rootErr(p, err)
	}
	out := RootList{Path: p, RealPath: real, Offset: q.Offset, Entries: []FSEntry{}, Self: entryOf(path.Base(real), self), Writable: true}
	if err := m.guard(path.Join(real, "x"), guardCreate); err != nil {
		out.Writable, out.Reason = false, err.Error()
	}
	var sfs unix.Statfs_t
	if unix.Fstatfs(int(d.Fd()), &sfs) == nil {
		out.FreeByte = sfs.Bavail * uint64(sfs.Bsize)
	}
	query := strings.ToLower(strings.TrimSpace(q.Query))
	type item struct {
		name, key string
		dir       bool
		info      fs.FileInfo
	}
	items := make([]item, 0, len(des))
	for _, e := range des {
		n := e.Name()
		if !q.Hidden && strings.HasPrefix(n, ".") {
			out.HiddenCount++
			continue
		}
		key := strings.ToLower(n)
		if query != "" && !strings.Contains(key, query) {
			continue
		}
		items = append(items, item{name: n, key: key, dir: e.IsDir()})
	}
	out.Total = len(items)
	stat := func(it *item) {
		if it.info == nil {
			it.info, _ = os.Lstat("/proc/self/fd/" + strconv.Itoa(int(d.Fd())) + "/" + it.name)
		}
	}
	// Ada göre sıralamada yalnızca görünen sayfa için stat çağrılır (büyük dizinlerde hız).
	if q.Sort == "size" || q.Sort == "modTime" {
		for i := range items {
			stat(&items[i])
		}
	}
	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if a.dir != b.dir {
			return a.dir
		}
		c := 0
		if a.info != nil && b.info != nil {
			if q.Sort == "size" {
				c = cmpInt64(a.info.Size(), b.info.Size())
			} else if q.Sort == "modTime" {
				c = a.info.ModTime().Compare(b.info.ModTime())
			}
		}
		if c == 0 {
			c = strings.Compare(a.key, b.key)
		}
		if q.Desc {
			return c > 0
		}
		return c < 0
	})
	for i := q.Offset; i < len(items) && i < q.Offset+q.Limit; i++ {
		stat(&items[i])
		if items[i].info == nil {
			continue // listeleme sırasında silinmiş
		}
		e := entryOf(items[i].name, items[i].info)
		if e.Type == "symlink" {
			e.Target, _ = readlinkAt(d, items[i].name)
			var st unix.Stat_t
			if unix.Fstatat(int(d.Fd()), items[i].name, &st, 0) == nil {
				e.TargetDir = st.Mode&unix.S_IFMT == unix.S_IFDIR
			}
		}
		out.Entries = append(out.Entries, e)
	}
	return out, nil
}

func cmpInt64(a, b int64) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

// RootFind, dizin ağacında ada göre arama yapar (sınırlı sonuç ve süre).
func (m *Manager) RootFind(ctx context.Context, dir, query string) (map[string]any, error) {
	p, err := CleanAbs(dir)
	if err != nil {
		return nil, err
	}
	query = strings.ToLower(strings.TrimSpace(query))
	if len(query) < 2 {
		return nil, opErr("en az 2 karakter girin")
	}
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return nil, rootErr(p, err)
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	found := []FSEntry{}
	truncated := false
	_ = filepath.WalkDir(real, func(f string, d fs.DirEntry, err error) error {
		if ctx.Err() != nil || len(found) >= maxFindResult {
			truncated = true
			return filepath.SkipAll
		}
		if err != nil {
			return nil
		}
		if d.IsDir() && f != real && withinAny([]string{"/proc", "/sys", "/dev"}, f) {
			return filepath.SkipDir
		}
		if f != real && strings.Contains(strings.ToLower(d.Name()), query) {
			if st, err := os.Lstat(f); err == nil {
				found = append(found, entryOf(f, st))
			}
		}
		return nil
	})
	return map[string]any{"path": p, "entries": found, "truncated": truncated}, nil
}

func openRegular(p place) (*os.File, fs.FileInfo, error) {
	fd, err := unix.Openat(p.fd, p.base, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, nil, rootErr(p.real(), err)
	}
	f := os.NewFile(uintptr(fd), p.real())
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		f.Close()
		return nil, nil, opErr("normal bir dosya değil: %s", p.real())
	}
	return f, st, nil
}

// panelOwnedConf, panelin ürettiği Nginx dosyalarının dosya yöneticisinden değiştirilmesini engeller.
func (m *Manager) panelOwnedConf(p place) error {
	if !within(m.nginxRoot(), p.real()) {
		return nil
	}
	f, _, err := openRegular(p)
	if err != nil {
		return nil
	}
	defer f.Close()
	head := make([]byte, len(Marker))
	n, _ := io.ReadFull(f, head)
	if h := string(head[:n]); strings.HasPrefix(h, Marker) || strings.HasPrefix(h, PanelMarkerPrefix) {
		return opErr("%s panel tarafından üretilir; ayarları ilgili site sayfasından değiştirin", p.real())
	}
	return nil
}

// RootRead, dosyanın bir parçasını okur. Küçük metin dosyaları bütün olarak ve düzenlenebilir döner.
func (m *Manager) RootRead(q RootRead) (RootFile, error) {
	p, err := CleanAbs(q.Path)
	if err != nil {
		return RootFile{}, err
	}
	pl, err := locateTarget(p)
	if err != nil {
		return RootFile{}, err
	}
	defer pl.close()
	if err := m.guard(pl.real(), guardRead); err != nil {
		return RootFile{}, err
	}
	f, st, err := openRegular(pl)
	if err != nil {
		return RootFile{}, err
	}
	defer f.Close()
	if q.Limit <= 0 || q.Limit > maxReadChunk {
		q.Limit = maxReadChunk
	}
	if q.Offset < 0 { // sondan okuma (günlük dosyaları)
		q.Offset = max(st.Size()+q.Offset, 0)
	}
	e := entryOf(pl.base, st)
	out := RootFile{Path: p, RealPath: pl.real(), Size: st.Size(), Offset: q.Offset, Mode: e.Mode, Octal: e.Octal, Owner: e.Owner, Group: e.Group, ModTime: st.ModTime()}
	if _, err := f.Seek(q.Offset, io.SeekStart); err != nil {
		return out, rootErr(p, err)
	}
	data, err := io.ReadAll(io.LimitReader(f, q.Limit+1)) // /proc dosyalarında boyut 0 görünür; okunan esas alınır
	if err != nil {
		return out, rootErr(p, err)
	}
	whole := q.Offset == 0 && int64(len(data)) <= q.Limit
	if int64(len(data)) > q.Limit {
		data = data[:q.Limit]
	}
	if !whole { // parça sınırı bir UTF-8 karakterini bölebilir
		for i := 0; i < 3 && len(data) > 0 && !utf8.RuneStart(data[0]); i++ {
			data = data[1:]
			out.Offset++
		}
		for i := 0; i < 3 && len(data) > 0; i++ {
			if r, n := utf8.DecodeLastRune(data); r == utf8.RuneError && n == 1 {
				data = data[:len(data)-1]
				continue
			}
			break
		}
	}
	out.Length = int64(len(data))
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		out.Binary = true
		out.Reason = "ikili dosya; indirerek görüntüleyin"
		return out, nil
	}
	out.Content = string(data)
	if !whole {
		out.Reason = fmt.Sprintf("dosya %d MB'tan büyük; parça parça görüntülenir", MaxEditBytes>>20)
		return out, nil
	}
	out.SHA256 = sha256Hex(data)
	if err := m.guard(pl.real(), guardWrite); err != nil {
		out.Reason = err.Error()
	} else if err := m.panelOwnedConf(pl); err != nil {
		out.Reason = err.Error()
	} else {
		out.Editable = true
	}
	return out, nil
}

// writeAt, içeriği aynı dizinde geçici dosyaya yazıp atomik olarak yerine taşır.
func writeAt(p place, r io.Reader, mode uint32, uid, gid int, replace bool) (int64, error) {
	tmp := randName(".orion-tmp-")
	fd, err := unix.Openat(p.fd, tmp, unix.O_CREAT|unix.O_EXCL|unix.O_WRONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0o600)
	if err != nil {
		return 0, err
	}
	f := os.NewFile(uintptr(fd), tmp)
	n, err := io.Copy(f, r)
	if err == nil && uid >= 0 {
		err = ignoreIfNotRoot(f.Chown(uid, gid))
	}
	if err == nil {
		err = f.Chmod(fs.FileMode(mode & 0o777))
	}
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		flags := uint(unix.RENAME_NOREPLACE)
		if replace {
			flags = 0
		}
		err = unix.Renameat2(p.fd, tmp, p.fd, p.base, flags)
	}
	if err != nil {
		_ = unix.Unlinkat(p.fd, tmp, 0)
	}
	return n, err
}

func ignoreIfNotRoot(err error) error {
	if os.Geteuid() != 0 {
		return nil // yalnızca testler
	}
	return err
}

// RootWrite, metin dosyasını kaydeder veya oluşturur.
func (m *Manager) RootWrite(ctx context.Context, q RootWrite) (RootResult, error) {
	p, err := CleanAbs(q.Path)
	if err != nil {
		return RootResult{}, err
	}
	if len(q.Content) > MaxEditBytes {
		return RootResult{}, opErr("düzenleyici en fazla %d MB kaydedebilir", MaxEditBytes>>20)
	}
	loc := locateTarget
	op := guardWrite
	if q.Create {
		loc, op = locate, guardCreate
		if err := ValidName(path.Base(p)); err != nil {
			return RootResult{}, err
		}
	}
	pl, err := loc(p)
	if err != nil {
		return RootResult{}, err
	}
	defer pl.close()
	if err := m.guard(pl.real(), op); err != nil {
		return RootResult{}, err
	}
	res := RootResult{OK: true, Count: 1, Bytes: int64(len(q.Content)), Path: p, SHA256: sha256Hex([]byte(q.Content))}
	uid, gid := ownerOfDir(pl)
	mode := fs.FileMode(0o644)
	if !q.Create {
		if err := m.panelOwnedConf(pl); err != nil {
			return RootResult{}, err
		}
		f, st, err := openRegular(pl)
		if err != nil {
			return RootResult{}, err
		}
		cur, err := io.ReadAll(io.LimitReader(f, MaxEditBytes+1))
		f.Close()
		if err != nil {
			return RootResult{}, rootErr(p, err)
		}
		if sha256Hex(cur) != q.SHA256 {
			return RootResult{}, opErr("dosya siz düzenlerken değişmiş; yeniden açıp tekrar deneyin")
		}
		mode = st.Mode().Perm()
		uid, gid, _ = statOwner(st)
	}
	if within("/etc", pl.real()) {
		m.mu.Lock()
		defer m.mu.Unlock()
		if _, err := os.Lstat(pl.at()); err == nil && q.Create {
			return RootResult{}, opErr("aynı adda bir öğe zaten var: %s", p)
		}
		c, err := m.writeConfigFile(ctx, pl.real(), []byte(q.Content), mode, uid, gid, "dosya düzenleme")
		if err != nil {
			return RootResult{}, err
		}
		res.BackupID = c.BackupID
		return res, nil
	}
	if _, err := writeAt(pl, strings.NewReader(q.Content), uint32(mode), uid, gid, !q.Create); err != nil {
		return RootResult{}, rootErr(p, err)
	}
	return res, nil
}

// RootMkdir, yeni klasör oluşturur; sahipliği üst dizinden alır.
func (m *Manager) RootMkdir(p string) (RootResult, error) {
	p, err := CleanAbs(p)
	if err != nil {
		return RootResult{}, err
	}
	if err := ValidName(path.Base(p)); err != nil {
		return RootResult{}, err
	}
	pl, err := locate(p)
	if err != nil {
		return RootResult{}, err
	}
	defer pl.close()
	if err := m.guard(pl.real(), guardCreate); err != nil {
		return RootResult{}, err
	}
	if err := unix.Mkdirat(pl.fd, pl.base, 0o755); err != nil {
		return RootResult{}, rootErr(p, err)
	}
	uid, gid := ownerOfDir(pl)
	if err := unix.Fchownat(pl.fd, pl.base, uid, gid, unix.AT_SYMLINK_NOFOLLOW); ignoreIfNotRoot(err) != nil {
		return RootResult{}, rootErr(p, err)
	}
	return RootResult{OK: true, Count: 1, Path: p}, nil
}

// openChildDir, üst dizinin tanımlayıcısına göre alt dizini bağlantı izlemeden açar.
func openChildDir(dirfd int, name string) (*os.File, error) {
	fd, err := unix.Openat(dirfd, name, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, &fs.PathError{Op: "open", Path: name, Err: err}
	}
	return os.NewFile(uintptr(fd), name), nil
}

// walkAt, ağacı tanımlayıcılar üzerinden (yarış koşulsuz) dolaşır. fn, dizinlerde içerikten önce çağrılır.
func walkAt(ctx context.Context, dirfd int, name, rel string, fn func(dirfd int, name, rel string, st *unix.Stat_t) error) error {
	if err := ctx.Err(); err != nil {
		return opErr("işlem iptal edildi veya zaman aşımına uğradı")
	}
	if strings.Count(rel, "/") > 500 {
		return opErr("dizin ağacı çok derin")
	}
	var st unix.Stat_t
	if err := unix.Fstatat(dirfd, name, &st, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return rootErr(rel, err)
	}
	if err := fn(dirfd, name, rel, &st); err != nil {
		if err == fs.SkipDir {
			return nil
		}
		return err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFDIR {
		return nil
	}
	d, err := openChildDir(dirfd, name)
	if err != nil {
		return rootErr(rel, err)
	}
	defer d.Close()
	names, err := d.Readdirnames(-1)
	if err != nil {
		return rootErr(rel, err)
	}
	for _, n := range names {
		if err := walkAt(ctx, int(d.Fd()), n, path.Join(rel, n), fn); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) fileTrash() string { return filepath.Join(m.Cfg.TrashDir, "files") }

var trashIDRe = regexp.MustCompile(`^[0-9]{8}-[0-9]{6}-[0-9a-f]{12}$`)

// loadedByNginx, yolun (veya altındaki bir dosyanın) Nginx tarafından yüklenip yüklenmediğini belirtir.
func (m *Manager) loadedByNginx(real string) bool {
	if !within(m.nginxRoot(), real) {
		return false
	}
	t, err := m.loadNginx()
	if err != nil {
		return false
	}
	for _, f := range t.files {
		if f.loaded && within(real, f.path) {
			return true
		}
	}
	return len(m.enabledLinks(real)) > 0
}

// RootDelete, öğeleri çöp kutusuna taşır; permanent ise kalıcı siler. /etc altındaki öğeler her zaman çöpe gider.
func (m *Manager) RootDelete(ctx context.Context, q RootPaths) (RootResult, error) {
	paths, err := cleanPaths(q.Paths)
	if err != nil {
		return RootResult{}, err
	}
	places := make([]place, 0, len(paths))
	defer func() {
		for _, p := range places {
			p.close()
		}
	}()
	// Önce tümü denetlenir; biri reddedilirse hiçbir şey silinmez.
	for _, p := range paths {
		pl, err := locate(p)
		if err != nil {
			return RootResult{}, err
		}
		places = append(places, pl)
		if _, err := os.Lstat(pl.at()); err != nil {
			return RootResult{}, rootErr(p, err)
		}
		if err := m.guard(pl.real(), guardRemove); err != nil {
			return RootResult{}, err
		}
		if err := m.panelOwnedConf(pl); err != nil {
			return RootResult{}, err
		}
		if m.loadedByNginx(pl.real()) {
			return RootResult{}, opErr("%s şu anda Nginx tarafından kullanılıyor; önce Nginx sayfasından yayından kaldırın", pl.real())
		}
	}
	res := RootResult{OK: true}
	for _, pl := range places {
		if q.Permanent && !within("/etc", pl.real()) {
			if err := removeTree(ctx, pl); err != nil {
				return res, partial(res.Count, err)
			}
		} else if err := m.toTrash(pl); err != nil {
			return res, partial(res.Count, err)
		}
		res.Count++
	}
	return res, nil
}

func partial(done int, err error) error {
	if done == 0 {
		return err
	}
	return opErr("%d öğe işlendikten sonra durdu: %v", done, err)
}

// removeTree, ağacı kalıcı siler; başka bir dosya sistemi bağlanmışsa durur.
func removeTree(ctx context.Context, pl place) error {
	var root unix.Stat_t
	if err := unix.Fstatat(pl.fd, pl.base, &root, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return rootErr(pl.real(), err)
	}
	err := walkAt(ctx, pl.fd, pl.base, pl.real(), func(_ int, _, rel string, st *unix.Stat_t) error {
		if st.Dev != root.Dev {
			return opErr("%s başka bir diske bağlı; silinmedi", rel)
		}
		return nil
	})
	if err != nil {
		return err
	}
	return rootErr(pl.real(), os.RemoveAll(pl.at()))
}

func (m *Manager) toTrash(pl place) error {
	now := time.Now().UTC()
	id := now.Format("20060102-150405") + "-" + randomHex(6)
	dir := filepath.Join(m.fileTrash(), id)
	st, err := os.Lstat(pl.at())
	if err != nil {
		return rootErr(pl.real(), err)
	}
	e := entryOf(pl.base, st)
	meta, _ := json.Marshal(TrashItem{ID: id, Path: pl.real(), Type: e.Type, Size: e.Size, Deleted: now})
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return opErr("çöp kutusu oluşturulamadı: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "meta.json"), meta, 0o600); err != nil {
		_ = os.RemoveAll(dir)
		return opErr("çöp kutusuna yazılamadı: %v", err)
	}
	if err := os.Rename(pl.at(), filepath.Join(dir, "item")); err != nil {
		_ = os.RemoveAll(dir)
		if errors.Is(err, syscall.EXDEV) {
			return opErr("%s başka bir diskte olduğundan çöp kutusuna taşınamıyor; kalıcı silmeyi seçin", pl.real())
		}
		return rootErr(pl.real(), err)
	}
	return nil
}

func (m *Manager) trashMeta(id string) (TrashItem, error) {
	var t TrashItem
	if !trashIDRe.MatchString(id) {
		return t, opErr("geçersiz çöp kutusu kimliği")
	}
	b, err := os.ReadFile(filepath.Join(m.fileTrash(), id, "meta.json"))
	if err != nil || json.Unmarshal(b, &t) != nil || t.ID != id {
		return t, opErr("çöp kutusunda bulunamadı")
	}
	return t, nil
}

// TrashList, çöp kutusundaki öğeleri yeniden eskiye döndürür.
func (m *Manager) TrashList() ([]TrashItem, error) {
	entries, err := os.ReadDir(m.fileTrash())
	if err != nil && !os.IsNotExist(err) {
		return nil, opErr("çöp kutusu okunamadı: %v", err)
	}
	out := []TrashItem{}
	for i := len(entries) - 1; i >= 0 && len(out) < 1000; i-- {
		if t, err := m.trashMeta(entries[i].Name()); err == nil {
			out = append(out, t)
		}
	}
	return out, nil
}

// TrashRestore, öğeyi eski yerine taşır; aynı adda öğe varsa üzerine yazmaz.
func (m *Manager) TrashRestore(id string) (RootResult, error) {
	t, err := m.trashMeta(id)
	if err != nil {
		return RootResult{}, err
	}
	pl, err := locate(t.Path)
	if err != nil {
		return RootResult{}, err
	}
	defer pl.close()
	if pl.real() != t.Path {
		return RootResult{}, opErr("%s artık başka bir yere işaret ediyor; geri yüklenmedi", path.Dir(t.Path))
	}
	if err := m.guard(pl.real(), guardCreate); err != nil {
		return RootResult{}, err
	}
	dir := filepath.Join(m.fileTrash(), id)
	if err := unix.Renameat2(unix.AT_FDCWD, filepath.Join(dir, "item"), pl.fd, pl.base, unix.RENAME_NOREPLACE); err != nil {
		return RootResult{}, rootErr(t.Path, err)
	}
	_ = os.RemoveAll(dir)
	return RootResult{OK: true, Count: 1, Path: t.Path}, nil
}

// TrashPurge, çöp kutusundaki öğeleri kalıcı siler.
func (m *Manager) TrashPurge(ids []string) (RootResult, error) {
	if len(ids) == 0 || len(ids) > 1000 {
		return RootResult{}, opErr("1-1000 öğe seçin")
	}
	res := RootResult{OK: true}
	for _, id := range ids {
		if _, err := m.trashMeta(id); err != nil {
			return res, partial(res.Count, err)
		}
		if err := os.RemoveAll(filepath.Join(m.fileTrash(), id)); err != nil {
			return res, partial(res.Count, opErr("silinemedi: %v", err))
		}
		res.Count++
	}
	return res, nil
}

// RootMove, öğeleri To'ya taşır. Tek öğede To yeni yoldur; To var olan bir dizinse içine taşınır.
func (m *Manager) RootMove(ctx context.Context, q RootPaths) (RootResult, error) {
	return m.transfer(ctx, q, true)
}

// RootCopy, öğeleri To'ya kopyalar.
func (m *Manager) RootCopy(ctx context.Context, q RootPaths) (RootResult, error) {
	return m.transfer(ctx, q, false)
}

func (m *Manager) transfer(ctx context.Context, q RootPaths, move bool) (RootResult, error) {
	paths, err := cleanPaths(q.Paths)
	if err != nil {
		return RootResult{}, err
	}
	to, err := CleanAbs(q.To)
	if err != nil {
		return RootResult{}, err
	}
	into := false
	if st, err := os.Stat(to); err == nil && st.IsDir() {
		into = true
	}
	if len(paths) > 1 && !into {
		return RootResult{}, opErr("hedef dizin bulunamadı: %s", to)
	}
	type job struct{ src, dst place }
	var jobs []job
	defer func() {
		for _, j := range jobs {
			j.src.close()
			j.dst.close()
		}
	}()
	for _, p := range paths {
		src, err := locate(p)
		if err != nil {
			return RootResult{}, err
		}
		target := to
		if into {
			target = path.Join(to, src.base)
		}
		if err := ValidName(path.Base(target)); err != nil {
			src.close()
			return RootResult{}, err
		}
		dst, err := locate(target)
		if err != nil {
			src.close()
			return RootResult{}, err
		}
		jobs = append(jobs, job{src, dst})
		if _, err := os.Lstat(src.at()); err != nil {
			return RootResult{}, rootErr(p, err)
		}
		if within(src.real(), dst.real()) {
			return RootResult{}, opErr("%s kendi içine %s", src.real(), map[bool]string{true: "taşınamaz", false: "kopyalanamaz"}[move])
		}
		if _, err := os.Lstat(dst.at()); err == nil {
			return RootResult{}, opErr("hedefte aynı adda bir öğe var: %s", dst.real())
		}
		if err := m.guard(dst.real(), guardCreate); err != nil {
			return RootResult{}, err
		}
		if move {
			if err := m.guard(src.real(), guardRemove); err != nil {
				return RootResult{}, err
			}
			if err := m.panelOwnedConf(src); err != nil {
				return RootResult{}, err
			}
			if m.loadedByNginx(src.real()) {
				return RootResult{}, opErr("%s şu anda Nginx tarafından kullanılıyor; önce Nginx sayfasından yayından kaldırın", src.real())
			}
		}
	}
	res := RootResult{OK: true}
	for _, j := range jobs {
		if move {
			err := unix.Renameat2(j.src.fd, j.src.base, j.dst.fd, j.dst.base, unix.RENAME_NOREPLACE)
			if errors.Is(err, syscall.EXDEV) { // farklı disk: sahiplik korunarak kopyala, sonra sil
				if err = m.copyTree(ctx, j.src, j.dst, true, &res); err == nil {
					err = removeTree(ctx, j.src)
				}
			}
			if err != nil {
				return res, partial(res.Count, rootErr(j.src.real(), err))
			}
		} else if err := m.copyTree(ctx, j.src, j.dst, false, &res); err != nil {
			return res, partial(res.Count, err)
		}
		res.Count++
		res.Path = j.dst.real()
	}
	return res, nil
}

// copyTree, ağacı kopyalar. preserve değilse sahiplik hedef dizinden alınır. Hata olursa yarım kopya silinir.
func (m *Manager) copyTree(ctx context.Context, src, dst place, preserve bool, res *RootResult) error {
	var need int64
	err := walkAt(ctx, src.fd, src.base, src.real(), func(_ int, _, rel string, st *unix.Stat_t) error {
		if st.Mode&unix.S_IFMT == unix.S_IFREG {
			need += st.Size
			return m.guard(rel, guardRead)
		}
		return nil
	})
	if err != nil {
		return err
	}
	var sfs unix.Statfs_t
	if unix.Statfs("/proc/self/fd/"+strconv.Itoa(dst.fd), &sfs) == nil {
		if free := int64(sfs.Bavail) * sfs.Bsize; need > free-(64<<20) {
			return opErr("hedef diskte yeterli yer yok (gerekli %d MB, boş %d MB)", need>>20, free>>20)
		}
	}
	uid, gid := ownerOfDir(dst)
	if err := copyAt(ctx, src.fd, src.base, dst.fd, dst.base, preserve, uid, gid, &res.Bytes, 0); err != nil {
		_ = os.RemoveAll(dst.at())
		return rootErr(src.real(), err)
	}
	return nil
}

func copyAt(ctx context.Context, sfd int, sname string, dfd int, dname string, preserve bool, uid, gid int, total *int64, depth int) error {
	if ctx.Err() != nil {
		return opErr("kopyalama iptal edildi veya zaman aşımına uğradı")
	}
	if depth > 500 {
		return opErr("dizin ağacı çok derin")
	}
	var st unix.Stat_t
	if err := unix.Fstatat(sfd, sname, &st, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return err
	}
	if preserve {
		uid, gid = int(st.Uid), int(st.Gid)
	}
	mode := st.Mode & 0o1777
	ts := []unix.Timespec{st.Atim, st.Mtim}
	switch st.Mode & unix.S_IFMT {
	case unix.S_IFLNK:
		buf := make([]byte, 4096)
		n, err := unix.Readlinkat(sfd, sname, buf)
		if err != nil {
			return err
		}
		if err := unix.Symlinkat(string(buf[:n]), dfd, dname); err != nil {
			return err
		}
	case unix.S_IFREG:
		in, err := unix.Openat(sfd, sname, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
		if err != nil {
			return err
		}
		inf := os.NewFile(uintptr(in), sname)
		defer inf.Close()
		out, err := unix.Openat(dfd, dname, unix.O_CREAT|unix.O_EXCL|unix.O_WRONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0o600)
		if err != nil {
			return err
		}
		outf := os.NewFile(uintptr(out), dname)
		n, err := io.Copy(outf, inf)
		*total += n
		if cerr := outf.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return err
		}
	case unix.S_IFDIR:
		if err := unix.Mkdirat(dfd, dname, 0o700); err != nil {
			return err
		}
		s, err := openChildDir(sfd, sname)
		if err != nil {
			return err
		}
		defer s.Close()
		d, err := openChildDir(dfd, dname)
		if err != nil {
			return err
		}
		defer d.Close()
		names, err := s.Readdirnames(-1)
		if err != nil {
			return err
		}
		for _, n := range names {
			if err := copyAt(ctx, int(s.Fd()), n, int(d.Fd()), n, preserve, uid, gid, total, depth+1); err != nil {
				return err
			}
		}
	default:
		return nil // soket, cihaz ve FIFO kopyalanmaz
	}
	if err := unix.Fchownat(dfd, dname, uid, gid, unix.AT_SYMLINK_NOFOLLOW); ignoreIfNotRoot(err) != nil {
		return err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFLNK {
		if err := chmodAt(dfd, dname, mode); err != nil {
			return err
		}
		_ = unix.UtimesNanoAt(dfd, dname, ts, unix.AT_SYMLINK_NOFOLLOW)
	}
	return nil
}

// chmodAt, bağlantı izlemeden izinleri değiştirir.
func chmodAt(dirfd int, name string, mode uint32) error {
	fd, err := unix.Openat(dirfd, name, unix.O_PATH|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	return unix.Chmod("/proc/self/fd/"+strconv.Itoa(fd), mode)
}

// attrs, chmod/chown için öğeleri denetleyip dolaşır. Sembolik bağlantılar atlanır.
func (m *Manager) attrs(ctx context.Context, q RootPaths, fn func(dirfd int, name string, st *unix.Stat_t) error) (RootResult, error) {
	paths, err := cleanPaths(q.Paths)
	if err != nil {
		return RootResult{}, err
	}
	var places []place
	defer func() {
		for _, p := range places {
			p.close()
		}
	}()
	for _, p := range paths {
		pl, err := locate(p)
		if err != nil {
			return RootResult{}, err
		}
		places = append(places, pl)
		if err := m.guard(pl.real(), guardAttr); err != nil {
			return RootResult{}, err
		}
		if _, err := os.Lstat(pl.at()); err != nil {
			return RootResult{}, rootErr(p, err)
		}
	}
	res := RootResult{OK: true}
	for _, pl := range places {
		err := walkAt(ctx, pl.fd, pl.base, pl.real(), func(dirfd int, name, rel string, st *unix.Stat_t) error {
			if st.Mode&unix.S_IFMT == unix.S_IFLNK {
				if rel == pl.real() {
					return opErr("%s sembolik bağlantı; hedefinin izinlerini değiştirin", rel)
				}
				return nil
			}
			if err := fn(dirfd, name, st); err != nil {
				return rootErr(rel, err)
			}
			res.Count++
			if !q.Recursive {
				return fs.SkipDir
			}
			return nil
		})
		if err != nil {
			return res, partial(res.Count, err)
		}
	}
	return res, nil
}

// RootChmod, izinleri değiştirir. Özyinelemeli kullanımda dosyalara çalıştırma biti yalnızca zaten varsa verilir.
func (m *Manager) RootChmod(ctx context.Context, q RootPaths) (RootResult, error) {
	if !modeRe.MatchString(q.Mode) {
		return RootResult{}, opErr("izinler 755 veya 0644 biçiminde olmalı")
	}
	v, _ := strconv.ParseUint(q.Mode, 8, 32)
	mode := uint32(v)
	if mode&0o6000 != 0 {
		return RootResult{}, opErr("setuid ve setgid bitleri güvenlik nedeniyle panelden verilemez")
	}
	return m.attrs(ctx, q, func(dirfd int, name string, st *unix.Stat_t) error {
		target := mode
		if q.Recursive && st.Mode&unix.S_IFMT == unix.S_IFREG && st.Mode&0o111 == 0 {
			target &^= 0o1111
		}
		return chmodAt(dirfd, name, target)
	})
}

func lookupID(name string, group bool) (int, error) {
	if name == "" {
		return -1, nil
	}
	if len(name) > 64 || strings.ContainsAny(name, "\x00:/\n") {
		return 0, opErr("geçersiz kullanıcı veya grup: %q", name)
	}
	if n, err := strconv.ParseUint(name, 10, 31); err == nil {
		return int(n), nil
	}
	if group {
		if g, err := user.LookupGroup(name); err == nil {
			return strconv.Atoi(g.Gid)
		}
		return 0, opErr("grup bulunamadı: %s", name)
	}
	if u, err := user.Lookup(name); err == nil {
		return strconv.Atoi(u.Uid)
	}
	return 0, opErr("kullanıcı bulunamadı: %s", name)
}

// RootChown, sahibi ve/veya grubu değiştirir.
func (m *Manager) RootChown(ctx context.Context, q RootPaths) (RootResult, error) {
	uid, err := lookupID(q.Owner, false)
	if err != nil {
		return RootResult{}, err
	}
	gid, err := lookupID(q.Group, true)
	if err != nil {
		return RootResult{}, err
	}
	if uid < 0 && gid < 0 {
		return RootResult{}, opErr("kullanıcı veya grup gerekli")
	}
	return m.attrs(ctx, q, func(dirfd int, name string, _ *unix.Stat_t) error {
		return unix.Fchownat(dirfd, name, uid, gid, unix.AT_SYMLINK_NOFOLLOW)
	})
}

// Accounts, /etc/passwd ve /etc/group içindeki adları döndürür.
func (m *Manager) Accounts() (AccountNames, error) {
	read := func(file string) []string {
		out := []string{}
		f, err := os.Open(file)
		if err != nil {
			return out
		}
		defer f.Close()
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			if n, _, ok := strings.Cut(sc.Text(), ":"); ok && n != "" {
				out = append(out, n)
			}
		}
		sort.Strings(out)
		return out
	}
	return AccountNames{Users: read("/etc/passwd"), Groups: read("/etc/group")}, nil
}

// RootZip, öğeleri hedef ZIP dosyasına arşivler.
func (m *Manager) RootZip(ctx context.Context, q RootPaths) (RootResult, error) {
	to, err := CleanAbs(q.To)
	if err != nil {
		return RootResult{}, err
	}
	if err := ValidName(path.Base(to)); err != nil {
		return RootResult{}, err
	}
	if !strings.HasSuffix(strings.ToLower(to), ".zip") {
		return RootResult{}, opErr("arşiv adı .zip ile bitmeli")
	}
	dst, err := locate(to)
	if err != nil {
		return RootResult{}, err
	}
	defer dst.close()
	if err := m.guard(dst.real(), guardCreate); err != nil {
		return RootResult{}, err
	}
	if _, err := os.Lstat(dst.at()); err == nil {
		return RootResult{}, opErr("aynı adda bir öğe zaten var: %s", to)
	}
	pr, pw := io.Pipe()
	var count int
	go func() {
		var err error
		count, err = m.zipTo(ctx, pw, q.Paths)
		_ = pw.CloseWithError(err)
	}()
	uid, gid := ownerOfDir(dst)
	n, err := writeAt(dst, pr, 0o644, uid, gid, false)
	_ = pr.CloseWithError(errors.New("kapandı"))
	if err != nil {
		return RootResult{}, rootErr(to, err)
	}
	return RootResult{OK: true, Count: count, Bytes: n, Path: to}, nil
}

// zipTo, seçilen öğeleri akış olarak ZIP'ler. Gizli anahtar içeren ağaçlar reddedilir.
func (m *Manager) zipTo(ctx context.Context, w io.Writer, list []string) (int, error) {
	paths, err := cleanPaths(list)
	if err != nil {
		return 0, err
	}
	zw := zip.NewWriter(w)
	count := 0
	for _, p := range paths {
		pl, err := locate(p)
		if err != nil {
			return count, err
		}
		err = walkAt(ctx, pl.fd, pl.base, pl.real(), func(dirfd int, name, rel string, st *unix.Stat_t) error {
			entry := path.Join(pl.base, strings.TrimPrefix(strings.TrimPrefix(rel, pl.real()), "/"))
			h := &zip.FileHeader{Name: entry, Method: zip.Deflate, Modified: time.Unix(st.Mtim.Sec, 0)}
			switch st.Mode & unix.S_IFMT {
			case unix.S_IFDIR:
				h.Name += "/"
				h.Method = zip.Store
				h.SetMode(fs.ModeDir | fs.FileMode(st.Mode&0o777))
				_, err := zw.CreateHeader(h)
				return err
			case unix.S_IFREG:
				if err := m.guard(rel, guardRead); err != nil {
					return err
				}
				if strings.HasPrefix(name, ".orion-tmp-") {
					return nil
				}
				fd, err := unix.Openat(dirfd, name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
				if err != nil {
					return rootErr(rel, err)
				}
				f := os.NewFile(uintptr(fd), name)
				defer f.Close()
				h.SetMode(fs.FileMode(st.Mode & 0o777))
				out, err := zw.CreateHeader(h)
				if err != nil {
					return err
				}
				_, err = io.Copy(out, f)
				count++
				return err
			}
			return nil // sembolik bağlantı ve özel dosyalar arşive eklenmez
		})
		pl.close()
		if err != nil {
			return count, err
		}
	}
	return count, zw.Close()
}

// RootUnzip, ZIP dosyasını önce boş bir çalışma dizinine açar, sonra hedefe taşır.
// Böylece bozuk arşiv hedefte yarım dosya bırakmaz ve var olan dosyaların üzerine sessizce yazılmaz.
func (m *Manager) RootUnzip(ctx context.Context, archive, to string) (RootResult, error) {
	a, err := CleanAbs(archive)
	if err != nil {
		return RootResult{}, err
	}
	if to, err = CleanAbs(to); err != nil {
		return RootResult{}, err
	}
	src, err := locateTarget(a)
	if err != nil {
		return RootResult{}, err
	}
	defer src.close()
	if err := m.guard(src.real(), guardRead); err != nil {
		return RootResult{}, err
	}
	f, st, err := openRegular(src)
	if err != nil {
		return RootResult{}, err
	}
	defer f.Close()
	real, err := filepath.EvalSymlinks(to)
	if err != nil {
		return RootResult{}, rootErr(to, err)
	}
	dfd, err := openDirReal(real)
	if err != nil {
		return RootResult{}, rootErr(to, err)
	}
	dst := place{fd: dfd, dir: real}
	defer dst.close()
	if err := m.guard(path.Join(real, "x"), guardCreate); err != nil {
		return RootResult{}, err
	}
	stage := randName(".orion-tmp-")
	if err := unix.Mkdirat(dfd, stage, 0o700); err != nil {
		return RootResult{}, rootErr(to, err)
	}
	sd, err := openChildDir(dfd, stage)
	if err != nil {
		return RootResult{}, rootErr(to, err)
	}
	defer sd.Close()
	defer os.RemoveAll(dst.child(stage))
	// extractZip yolları metin olarak birleştirir; çalışma dizini yalnızca root'a açık olduğundan güvenlidir.
	files, total, err := extractZip(f, st.Size(), "/proc/self/fd/"+strconv.Itoa(int(sd.Fd())), false)
	if err != nil {
		return RootResult{}, rootErr(a, err)
	}
	names, err := sd.Readdirnames(-1)
	if err != nil {
		return RootResult{}, rootErr(to, err)
	}
	for _, n := range names {
		if err := m.guard(path.Join(real, n), guardCreate); err != nil {
			return RootResult{}, err
		}
		if _, err := os.Lstat(dst.child(n)); err == nil {
			return RootResult{}, opErr("hedefte aynı adda öğe var, hiçbir şey açılmadı: %s", path.Join(to, n))
		}
	}
	uid, gid := ownerOfDir(dst)
	for _, n := range names {
		err := walkAt(ctx, int(sd.Fd()), n, n, func(fd int, name, _ string, _ *unix.Stat_t) error {
			return ignoreIfNotRoot(unix.Fchownat(fd, name, uid, gid, unix.AT_SYMLINK_NOFOLLOW))
		})
		if err == nil {
			err = unix.Renameat2(int(sd.Fd()), n, dfd, n, unix.RENAME_NOREPLACE)
		}
		if err != nil {
			return RootResult{}, rootErr(path.Join(to, n), err)
		}
	}
	return RootResult{OK: true, Count: files, Bytes: total, Path: to}, nil
}

// RootUpload, yüklenen geçici dosyayı hedef dizine yerleştirir.
func (m *Manager) RootUpload(ctx context.Context, q RootUpload) (RootResult, error) {
	dir, err := CleanAbs(q.Dir)
	if err != nil {
		return RootResult{}, err
	}
	if err := ValidName(q.Name); err != nil {
		return RootResult{}, err
	}
	if filepath.Dir(q.Source) != m.Cfg.UploadDir || !strings.HasPrefix(filepath.Base(q.Source), "up-") {
		return RootResult{}, opErr("geçersiz yükleme kaynağı")
	}
	fd, err := unix.Open(q.Source, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return RootResult{}, opErr("yüklenen dosya bulunamadı")
	}
	src := os.NewFile(uintptr(fd), "upload")
	defer src.Close()
	sst, err := src.Stat()
	if err != nil || !sst.Mode().IsRegular() {
		return RootResult{}, opErr("yüklenen dosya geçersiz")
	}
	target := path.Join(dir, q.Name)
	pl, err := locate(target)
	if err != nil {
		return RootResult{}, err
	}
	defer pl.close()
	if err := m.guard(pl.real(), guardCreate); err != nil {
		return RootResult{}, err
	}
	uid, gid := ownerOfDir(pl)
	mode := uint32(0o644)
	exists := false
	if st, err := os.Lstat(pl.at()); err == nil {
		if !q.Overwrite {
			return RootResult{}, opErr("aynı adda bir dosya zaten var: %s", target)
		}
		if !st.Mode().IsRegular() {
			return RootResult{}, opErr("%s normal bir dosya değil; üzerine yazılamaz", target)
		}
		if err := m.guard(pl.real(), guardWrite); err != nil {
			return RootResult{}, err
		}
		if err := m.panelOwnedConf(pl); err != nil {
			return RootResult{}, err
		}
		exists, mode = true, uint32(st.Mode().Perm())
		uid, gid, _ = statOwner(st)
	}
	res := RootResult{OK: true, Count: 1, Bytes: sst.Size(), Path: target}
	if within("/etc", pl.real()) && sst.Size() <= maxConfigSnapshotBytes {
		data, err := io.ReadAll(src)
		if err != nil {
			return RootResult{}, rootErr(target, err)
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		c, err := m.writeConfigFile(ctx, pl.real(), data, fs.FileMode(mode), uid, gid, "dosya yükleme")
		res.BackupID = c.BackupID
		return res, err
	}
	if _, err := writeAt(pl, src, mode, uid, gid, exists); err != nil {
		return RootResult{}, rootErr(target, err)
	}
	return res, nil
}

// ServeRootDownload, tek dosyayı olduğu gibi (aralık istekleriyle), dizin veya çoklu seçimi ZIP akışı olarak gönderir.
func (m *Manager) ServeRootDownload(w http.ResponseWriter, r *http.Request, paths []string) error {
	list, err := cleanPaths(paths)
	if err != nil {
		return err
	}
	if len(list) == 1 {
		pl, err := locateTarget(list[0])
		if err != nil {
			return err
		}
		defer pl.close()
		if st, err := os.Lstat(pl.at()); err != nil {
			return rootErr(list[0], err)
		} else if st.Mode().IsRegular() {
			if err := m.guard(pl.real(), guardRead); err != nil {
				return err
			}
			f, st, err := openRegular(pl)
			if err != nil {
				return err
			}
			defer f.Close()
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("X-Orion-Kind", "file")
			http.ServeContent(w, r, "", st.ModTime(), f)
			return nil
		}
	}
	// Başlıklar gönderilmeden önce tüm ağaç denetlenir; sonradan hata verip bozuk ZIP bırakılmaz.
	for _, p := range list {
		pl, err := locate(p)
		if err != nil {
			return err
		}
		err = walkAt(r.Context(), pl.fd, pl.base, pl.real(), func(_ int, _, rel string, st *unix.Stat_t) error {
			if st.Mode&unix.S_IFMT == unix.S_IFREG {
				return m.guard(rel, guardRead)
			}
			return nil
		})
		pl.close()
		if err != nil {
			return err
		}
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("X-Orion-Kind", "zip")
	if _, err := m.zipTo(r.Context(), w, list); err != nil {
		panic(http.ErrAbortHandler) // istemci yarım arşivi tam sanmasın
	}
	return nil
}
