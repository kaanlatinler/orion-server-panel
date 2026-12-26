package hosting

// Panel dışında oluşturulmuş Nginx yapılandırmalarının düzenlenmesi. Her değişiklik:
// önce yedeklenir, sonra yazılır, "nginx -t" ile sınanır ve başarısızsa eski haline döner.
// Site dosyalarına (web root) hiçbir işlem dokunmaz.

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

var confNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$`)

const disabledSuffix = ".disabled"

// NginxFile, bir yapılandırma dosyasının özetidir.
type NginxFile struct {
	Path string `json:"path"`
	Name string `json:"name"`
	// Group: "main", "site", "conf", "snippet".
	Group   string `json:"group"`
	Enabled bool   `json:"enabled"`
	// Owner: "external", "orion" (panelin ürettiği site) veya "panel" (panelin kendisi).
	Owner     string    `json:"owner"`
	Editable  bool      `json:"editable"`
	Removable bool      `json:"removable"`
	Hostnames []string  `json:"hostnames"`
	Size      int64     `json:"size"`
	ModTime   time.Time `json:"modTime"`
	Error     string    `json:"error,omitempty"`
}

func (m *Manager) describeConf(t *ngxTree, f *ngxFile) NginxFile {
	n := NginxFile{Path: f.path, Name: filepath.Base(f.path), Enabled: f.loaded, Owner: "external", Hostnames: []string{}}
	if st, err := os.Stat(f.path); err == nil {
		n.Size, n.ModTime = st.Size(), st.ModTime()
	}
	if f.err != nil {
		n.Error = f.err.Error()
	}
	for _, s := range f.servers {
		for _, h := range s.names() {
			if h != "_" && !contains(n.Hostnames, h) {
				n.Hostnames = append(n.Hostnames, h)
			}
		}
		for _, d := range s.flat {
			if d.Name == "proxy_pass" && len(d.Args) > 0 {
				if p := upstreamPort(resolveUpstream(d.Args[0], t.upstreams)); p > 0 && m.panelPort(p) {
					n.Owner = "panel"
				}
			}
		}
	}
	dir := filepath.Dir(f.path)
	switch {
	case f.path == filepath.Join(t.root, "nginx.conf"):
		n.Group = "main"
	case dir == m.Cfg.NginxAvailableDir || dir == m.Cfg.NginxEnabledDir || len(f.servers) > 0:
		n.Group = "site"
	case dir == filepath.Join(t.root, "conf.d"):
		n.Group = "conf"
	default:
		n.Group = "snippet"
	}
	if f.managed() {
		n.Owner = "orion"
	}
	if f.panel() {
		n.Owner = "panel"
	}
	n.Editable = n.Owner == "external" && within(t.root, f.path)
	n.Removable = n.Editable && (dir == m.Cfg.NginxAvailableDir || dir == m.Cfg.NginxEnabledDir || dir == filepath.Join(t.root, "conf.d"))
	return n
}

// panelPort, yerel portu panelin kendi servisleri dinliyorsa true döner.
func (m *Manager) panelPort(port int) bool {
	s := listeningServicesCached()[port].Service
	return s == "orion-web" || s == "orion-api"
}

// NginxFiles, Nginx'in yüklediği ve etkin olmayan tüm yapılandırma dosyalarını listeler.
func (m *Manager) NginxFiles() ([]NginxFile, error) {
	t, err := m.loadNginx()
	if err != nil {
		return nil, err
	}
	out := make([]NginxFile, 0, len(t.order))
	for _, p := range t.order {
		out = append(out, m.describeConf(t, t.files[p]))
	}
	rank := map[string]int{"site": 0, "conf": 1, "main": 2, "snippet": 3}
	sort.SliceStable(out, func(i, j int) bool {
		if rank[out[i].Group] != rank[out[j].Group] {
			return rank[out[i].Group] < rank[out[j].Group]
		}
		return out[i].Path < out[j].Path
	})
	return out, nil
}

// confByPath, yalnızca keşfedilen dosyalara erişim verir; rastgele yol kabul edilmez.
func (m *Manager) confByPath(path string) (*ngxTree, *ngxFile, NginxFile, error) {
	t, err := m.loadNginx()
	if err != nil {
		return nil, nil, NginxFile{}, err
	}
	f, ok := t.files[path]
	if !ok {
		return nil, nil, NginxFile{}, opErr("Nginx yapılandırma dosyası bulunamadı: %s", path)
	}
	return t, f, m.describeConf(t, f), nil
}

// NginxContent, dosyanın içeriği ve değişiklik denetimi için özetidir.
type NginxContent struct {
	NginxFile
	Content string `json:"content"`
	SHA256  string `json:"sha256"`
}

func (m *Manager) ReadNginxFile(path string) (NginxContent, error) {
	_, f, info, err := m.confByPath(path)
	if err != nil {
		return NginxContent{}, err
	}
	return NginxContent{NginxFile: info, Content: f.src, SHA256: sha256Hex([]byte(f.src))}, nil
}

// ConfigChange, bir yapılandırma değişikliğinin sonucudur.
type ConfigChange struct {
	Path     string `json:"path"`
	SHA256   string `json:"sha256,omitempty"`
	BackupID string `json:"backupId,omitempty"`
	Changed  bool   `json:"changed"`
}

// changeConf, m.mu tutulurken dosyayı yedekler, yazar ve Nginx'i sınayıp yeniler.
func (m *Manager) changeConf(ctx context.Context, path, content, reason string) (ConfigChange, error) {
	res := ConfigChange{Path: path, SHA256: sha256Hex([]byte(content))}
	if len(content) > maxExternalConfBytes {
		return res, opErr("yapılandırma dosyası çok büyük")
	}
	st, err := os.Lstat(path)
	if err != nil || !st.Mode().IsRegular() {
		return res, opErr("%s normal bir dosya değil", path)
	}
	old, err := os.ReadFile(path)
	if err != nil {
		return res, opErr("dosya okunamadı: %v", err)
	}
	if string(old) == content {
		return res, nil
	}
	if res.BackupID, err = m.snapshotConfig(path, reason); err != nil {
		return res, err
	}
	uid, gid, ok := statOwner(st)
	if !ok {
		uid, gid = -1, -1
	}
	if err := replaceFile(path, []byte(content), st.Mode().Perm(), uid, gid); err != nil {
		return res, opErr("dosya yazılamadı: %v", err)
	}
	if err := m.testAndReload(ctx); err != nil {
		if rerr := replaceFile(path, old, st.Mode().Perm(), uid, gid); rerr != nil {
			return res, opErr("%v\n\nDİKKAT: önceki yapılandırma geri yazılamadı (%v). Yedek kimliği: %s", err, rerr, res.BackupID)
		}
		_ = m.testAndReload(ctx)
		return res, err
	}
	res.Changed = true
	return res, nil
}

func editableErr(info NginxFile) error {
	switch {
	case info.Owner == "panel":
		return opErr("%s panelin kendi yapılandırmasıdır; panelden değiştirilemez", info.Path)
	case info.Owner == "orion":
		return opErr("%s panel tarafından üretilir; ayarları site sayfasından değiştirin", info.Path)
	case !info.Editable:
		return opErr("%s Nginx yapılandırma dizininin dışında; dosya yöneticisinden düzenleyin", info.Path)
	}
	return nil
}

// WriteNginxFile, mevcut bir dosyayı günceller. expected, düzenlemeye başlanan sürümün özetidir;
// dosya bu arada değiştiyse yazılmaz.
func (m *Manager) WriteNginxFile(ctx context.Context, path, content, expected string) (ConfigChange, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, f, info, err := m.confByPath(path)
	if err != nil {
		return ConfigChange{}, err
	}
	if err := editableErr(info); err != nil {
		return ConfigChange{}, err
	}
	if sha256Hex([]byte(f.src)) != expected {
		return ConfigChange{}, opErr("dosya siz düzenlerken değişmiş; yeniden açıp tekrar deneyin")
	}
	if _, err := parseNginx(content); err != nil {
		return ConfigChange{}, opErr("yapılandırma hatalı, kaydedilmedi: %v", err)
	}
	return m.changeConf(ctx, path, content, "nginx düzenleme")
}

// CreateNginxFile, sites-available altında yeni dosya oluşturur ve istenirse etkinleştirir.
func (m *Manager) CreateNginxFile(ctx context.Context, name, content string, enable bool) (ConfigChange, error) {
	if !confNameRe.MatchString(name) || skipConfName(name) || strings.HasPrefix(name, "orion-") {
		return ConfigChange{}, opErr("geçersiz dosya adı: %q (harf, rakam, nokta, tire; \"orion-\" ile başlayamaz)", name)
	}
	if len(content) > maxExternalConfBytes {
		return ConfigChange{}, opErr("yapılandırma dosyası çok büyük")
	}
	if strings.HasPrefix(content, Marker) || strings.HasPrefix(content, PanelMarkerPrefix) {
		return ConfigChange{}, opErr("içerik panelin işaret satırıyla başlayamaz")
	}
	if _, err := parseNginx(content); err != nil {
		return ConfigChange{}, opErr("yapılandırma hatalı, oluşturulmadı: %v", err)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	path := filepath.Join(m.Cfg.NginxAvailableDir, name)
	link := filepath.Join(m.Cfg.NginxEnabledDir, name)
	for _, p := range []string{path, link} {
		if _, err := os.Lstat(p); err == nil {
			return ConfigChange{}, opErr("%s zaten var", p)
		}
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY|syscallNoFollow, 0o644)
	if err != nil {
		return ConfigChange{}, opErr("dosya oluşturulamadı: %v", err)
	}
	_, err = f.WriteString(content)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(path)
		return ConfigChange{}, opErr("dosya yazılamadı: %v", err)
	}
	if enable {
		if err := os.Symlink(path, link); err != nil {
			_ = os.Remove(path)
			return ConfigChange{}, opErr("etkinleştirilemedi: %v", err)
		}
		if err := m.testAndReload(ctx); err != nil {
			_ = os.Remove(link)
			_ = os.Remove(path)
			_ = m.testAndReload(ctx)
			return ConfigChange{}, err
		}
	}
	return ConfigChange{Path: path, SHA256: sha256Hex([]byte(content)), Changed: true}, nil
}

// enabledLinks, sites-enabled altında path dosyasını gösteren bağlantıları döndürür.
func (m *Manager) enabledLinks(path string) map[string]string {
	out := map[string]string{}
	entries, _ := os.ReadDir(m.Cfg.NginxEnabledDir)
	for _, e := range entries {
		p := filepath.Join(m.Cfg.NginxEnabledDir, e.Name())
		if e.Type()&os.ModeSymlink == 0 {
			continue
		}
		if real, err := filepath.EvalSymlinks(p); err == nil && real == path {
			target, _ := os.Readlink(p)
			out[p] = target
		}
	}
	return out
}

// SetNginxFileEnabled, dosyayı silmeden yayına alır veya yayından kaldırır.
func (m *Manager) SetNginxFileEnabled(ctx context.Context, path string, enabled bool) (ConfigChange, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, _, info, err := m.confByPath(path)
	if err != nil {
		return ConfigChange{}, err
	}
	if err := editableErr(info); err != nil {
		return ConfigChange{}, err
	}
	if !info.Removable {
		return ConfigChange{}, opErr("%s etkinleştirilebilen bir site dosyası değil", path)
	}
	if info.Enabled == enabled {
		return ConfigChange{Path: path}, nil
	}
	dir, base := filepath.Split(path)
	dir = filepath.Clean(dir)
	res := ConfigChange{Path: path, Changed: true}
	var undo func()
	switch {
	case dir == m.Cfg.NginxAvailableDir && enabled:
		link := filepath.Join(m.Cfg.NginxEnabledDir, base)
		if err := os.Symlink(path, link); err != nil {
			return res, opErr("etkinleştirilemedi: %v", err)
		}
		undo = func() { _ = os.Remove(link) }
	case dir == m.Cfg.NginxAvailableDir:
		links := m.enabledLinks(path)
		if len(links) == 0 {
			return res, opErr("%s sites-enabled dışındaki bir include satırıyla yükleniyor; otomatik kapatılamaz", path)
		}
		undo = func() {
			for l, target := range links {
				_ = os.Symlink(target, l)
			}
		}
		for l := range links {
			if err := os.Remove(l); err != nil {
				undo()
				return res, opErr("devre dışı bırakılamadı: %v", err)
			}
		}
	default:
		// conf.d dosyası veya doğrudan sites-enabled içine yazılmış dosya: yeniden adlandırılarak kapatılır.
		var dst string
		switch {
		case dir == m.Cfg.NginxEnabledDir:
			dst = filepath.Join(m.Cfg.NginxAvailableDir, base)
		case enabled:
			dst = strings.TrimSuffix(path, disabledSuffix)
		default:
			dst = path + disabledSuffix
		}
		if dst == path || filepath.Dir(dst) == filepath.Join(t.root, "conf.d") && enabled && !strings.HasSuffix(dst, ".conf") {
			return res, opErr("%s etkinleştirilemiyor: conf.d altındaki dosya adı .conf ile bitmeli", path)
		}
		if _, err := os.Lstat(dst); err == nil {
			return res, opErr("%s zaten var", dst)
		}
		if err := os.Rename(path, dst); err != nil {
			return res, opErr("dosya taşınamadı: %v", err)
		}
		res.Path = dst
		undo = func() { _ = os.Rename(dst, path) }
	}
	if err := m.testAndReload(ctx); err != nil {
		undo()
		_ = m.testAndReload(ctx)
		return ConfigChange{Path: path}, err
	}
	return res, nil
}

// RemoveNginxFile, dosyayı yedekledikten sonra kaldırır. Web root'a dokunmaz.
func (m *Manager) RemoveNginxFile(ctx context.Context, path string) (ConfigChange, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.removeConf(ctx, path)
}

func (m *Manager) removeConf(ctx context.Context, path string) (ConfigChange, error) {
	_, f, info, err := m.confByPath(path)
	if err != nil {
		return ConfigChange{}, err
	}
	if err := editableErr(info); err != nil {
		return ConfigChange{}, err
	}
	if !info.Removable {
		return ConfigChange{}, opErr("%s silinebilen bir site dosyası değil", path)
	}
	st, err := os.Lstat(path)
	if err != nil {
		return ConfigChange{}, opErr("dosya okunamadı: %v", err)
	}
	res := ConfigChange{Path: path}
	if res.BackupID, err = m.snapshotConfig(path, "nginx dosyası kaldırma"); err != nil {
		return res, err
	}
	links := m.enabledLinks(path)
	for l := range links {
		_ = os.Remove(l)
	}
	undo := func() {
		uid, gid, _ := statOwner(st)
		_ = replaceFile(path, []byte(f.src), st.Mode().Perm(), uid, gid)
		for l, target := range links {
			_ = os.Symlink(target, l)
		}
		_ = m.testAndReload(ctx)
	}
	if err := os.Remove(path); err != nil {
		undo()
		return res, opErr("dosya kaldırılamadı: %v", err)
	}
	if err := m.testAndReload(ctx); err != nil {
		undo()
		return res, err
	}
	res.Changed = true
	return res, nil
}

// serversOf, etkin veya değil, hostname'i birincil ad olarak taşıyan sunucu bloklarını döndürür.
func (m *Manager) serversOf(t *ngxTree, hostname string) (ExternalSite, []*ngxServerRef, error) {
	var site *ExternalSite
	for _, s := range m.externalFrom(t) {
		if s.Hostname == hostname {
			site = &s
			break
		}
	}
	if site == nil {
		return ExternalSite{}, nil, opErr("site bulunamadı: %s", hostname)
	}
	if site.Panel {
		return *site, nil, opErr("%s panelin kendi adresidir; panelden değiştirilemez", hostname)
	}
	var out []*ngxServerRef
	for _, s := range t.servers {
		if s.file.managed() || !contains(site.ConfigPaths, s.file.path) {
			continue
		}
		h := siteHost(s.names())
		if h == hostname || contains(site.Aliases, h) {
			out = append(out, s)
		}
	}
	return *site, out, nil
}

// editByFile, sunucu bloklarına ait düzenlemeleri dosyalara göre toplar ve sırayla uygular.
// Bir dosya başarısız olursa daha önce değiştirilenler geri alınır.
func (m *Manager) editByFile(ctx context.Context, t *ngxTree, edits map[string][]ngxEdit, reason string) (ConfigChange, error) {
	type done struct{ path, old string }
	var applied []done
	var res ConfigChange
	paths := make([]string, 0, len(edits))
	for p := range edits {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	for _, p := range paths {
		if err := editableErr(m.describeConf(t, t.files[p])); err != nil {
			return res, err
		}
	}
	for _, p := range paths {
		r, err := m.changeConf(ctx, p, applyEdits(t.files[p].src, edits[p]), reason)
		if err != nil {
			for i := len(applied) - 1; i >= 0; i-- {
				_, _ = m.changeConf(ctx, applied[i].path, applied[i].old, reason+" (geri alma)")
			}
			return r, err
		}
		if r.Changed {
			applied = append(applied, done{p, t.files[p].src})
			res = r
		} else if res.Path == "" {
			res = r
		}
	}
	return res, nil
}

// SiteEdit, mevcut sitenin değiştirilebilen alanlarıdır; nil olan alan değişmez.
type SiteEdit struct {
	Hostname string    `json:"hostname"`
	Root     *string   `json:"root,omitempty"`
	Aliases  *[]string `json:"aliases,omitempty"`
}

// EditExternalSite, yalnızca ilgili direktifleri değiştirir; dosyanın kalanı aynen korunur.
func (m *Manager) EditExternalSite(ctx context.Context, p SiteEdit) (ConfigChange, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, err := m.loadNginx()
	if err != nil {
		return ConfigChange{}, err
	}
	site, servers, err := m.serversOf(t, p.Hostname)
	if err != nil {
		return ConfigChange{}, err
	}
	edits := map[string][]ngxEdit{}
	if p.Root != nil && *p.Root != site.Root {
		root := *p.Root
		if !filepath.IsAbs(root) || filepath.Clean(root) != root || root == "/" || strings.ContainsAny(root, "\x00\n\r$") {
			return ConfigChange{}, opErr("web kök dizini mutlak ve temiz bir yol olmalı: %q", root)
		}
		if st, err := os.Stat(root); err != nil || !st.IsDir() {
			return ConfigChange{}, opErr("web kök dizini bulunamadı: %s", root)
		}
		if withinAny([]string{"/etc", "/root", "/proc", "/sys", "/dev", "/boot", "/opt/orion", "/var/lib/orion", "/var/backups"}, root) {
			return ConfigChange{}, opErr("%s web üzerinden yayınlanamaz", root)
		}
		n := 0
		for _, s := range servers {
			for _, d := range collectIn(s.dir, "root") {
				if len(d.Args) == 1 && filepath.Clean(d.Args[0]) == site.Root {
					edits[s.file.path] = append(edits[s.file.path], ngxEdit{d.ArgsStart, d.ArgsEnd, ngxQuote(root)})
					n++
				}
			}
		}
		if n == 0 {
			return ConfigChange{}, opErr("bu sitenin web kök dizini kendi dosyasında tanımlı değil; Nginx yapılandırmasını elle düzenleyin")
		}
	}
	if p.Aliases != nil {
		want := *p.Aliases
		if len(want) > 50 {
			return ConfigChange{}, opErr("en fazla 50 takma ad eklenebilir")
		}
		others := map[string]bool{}
		for _, s := range m.externalFrom(t) {
			if s.Hostname != site.Hostname && s.Enabled {
				others[s.Hostname] = true
				for _, a := range s.Aliases {
					others[a] = true
				}
			}
		}
		seen := map[string]bool{site.Hostname: true}
		for _, a := range want {
			if !(ValidHostname(a) || strings.HasPrefix(a, "*.") && ValidHostname(a[2:])) || seen[a] {
				return ConfigChange{}, opErr("geçersiz veya tekrarlanan ad: %q", a)
			}
			if others[a] {
				return ConfigChange{}, opErr("%s başka bir sitede kullanılıyor", a)
			}
			seen[a] = true
		}
		for _, s := range servers {
			names := s.names()
			if siteHost(names) != site.Hostname {
				// Takma ada ait ayrı yönlendirme bloğu: ad listeden çıkarıldıysa elle silinmelidir.
				if h := siteHost(names); !contains(want, h) {
					return ConfigChange{}, opErr("%s ayrı bir server bloğunda tanımlı; kaldırmak için Nginx yapılandırmasını düzenleyin", h)
				}
				continue
			}
			sn := s.dir.find("server_name")
			if len(sn) != 1 {
				return ConfigChange{}, opErr("server_name satırı tek değil; Nginx yapılandırmasını elle düzenleyin")
			}
			list := []string{site.Hostname}
			for _, a := range want {
				if !m.inSeparateBlock(servers, site.Hostname, a) {
					list = append(list, a)
				}
			}
			for _, n := range sn[0].Args { // regex veya "_" gibi özel adlar korunur
				if n == "_" || strings.HasPrefix(n, "~") || strings.HasPrefix(n, ".") {
					list = append(list, ngxQuote(n))
				}
			}
			edits[s.file.path] = append(edits[s.file.path], ngxEdit{sn[0].ArgsStart, sn[0].ArgsEnd, strings.Join(list, " ")})
		}
	}
	if len(edits) == 0 {
		return ConfigChange{}, nil
	}
	return m.editByFile(ctx, t, edits, "site ayarı: "+site.Hostname)
}

func (m *Manager) inSeparateBlock(servers []*ngxServerRef, primary, name string) bool {
	for _, s := range servers {
		if n := s.names(); siteHost(n) != primary && contains(n, name) {
			return true
		}
	}
	return false
}

func collectIn(d *ngxDirective, name string) []*ngxDirective {
	var out []*ngxDirective
	for _, c := range d.Block {
		if c.Name == name {
			out = append(out, c)
		}
		out = append(out, collectIn(c, name)...)
	}
	return out
}

// RemoveExternalSite, sitenin server bloklarını yapılandırmadan çıkarır. Dosyada başka site yoksa
// dosyanın tamamı kaldırılır. Web dosyaları, veritabanları ve sertifikalar korunur.
func (m *Manager) RemoveExternalSite(ctx context.Context, hostname string) (ConfigChange, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, err := m.loadNginx()
	if err != nil {
		return ConfigChange{}, err
	}
	_, servers, err := m.serversOf(t, hostname)
	if err != nil {
		return ConfigChange{}, err
	}
	byFile := map[*ngxFile][]*ngxServerRef{}
	for _, s := range servers {
		byFile[s.file] = append(byFile[s.file], s)
	}
	edits := map[string][]ngxEdit{}
	var whole []string
	for f, list := range byFile {
		if len(list) == len(f.servers) && m.describeConf(t, f).Removable {
			whole = append(whole, f.path)
			continue
		}
		for _, s := range list {
			end := s.dir.End
			if end < len(f.src) && f.src[end] == '\n' {
				end++
			}
			edits[f.path] = append(edits[f.path], ngxEdit{s.dir.Start, end, "# " + hostname + " Orion panelinden kaldırıldı\n"})
		}
	}
	var res ConfigChange
	if len(edits) > 0 {
		if res, err = m.editByFile(ctx, t, edits, "site kaldırma: "+hostname); err != nil {
			return res, err
		}
	}
	sort.Strings(whole)
	for _, p := range whole {
		if res, err = m.removeConf(ctx, p); err != nil {
			return res, err
		}
	}
	return res, nil
}

// RestoreSnapshot, saklanan kopyayı eski yerine yazar. Nginx dosyalarında test başarısızsa geri alınır.
func (m *Manager) RestoreSnapshot(ctx context.Context, id string) (ConfigChange, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, data, err := m.snapshotBytes(id)
	if err != nil {
		return ConfigChange{}, err
	}
	parent, err := filepath.EvalSymlinks(filepath.Dir(s.Path))
	if err != nil || parent != filepath.Dir(s.Path) {
		return ConfigChange{}, opErr("%s dizini artık yok veya değişmiş", filepath.Dir(s.Path))
	}
	if err := m.guard(s.Path, guardWrite); err != nil {
		return ConfigChange{}, err
	}
	return m.writeConfigFile(ctx, s.Path, data, os.FileMode(s.Mode), s.UID, s.GID, "geri yükleme: "+id)
}

// writeConfigFile, /etc altındaki bir dosyayı yedekleyip yazar; bilinen servis yapılandırmalarını
// (Nginx, SSH, sudoers.d) yayına almadan önce sınar ve başarısızsa geri alır. m.mu tutulmalıdır.
func (m *Manager) writeConfigFile(ctx context.Context, path string, data []byte, mode os.FileMode, uid, gid int, reason string) (ConfigChange, error) {
	res := ConfigChange{Path: path, SHA256: sha256Hex(data)}
	var old []byte
	st, err := os.Lstat(path)
	existed := err == nil
	if existed {
		if !st.Mode().IsRegular() {
			return res, opErr("%s normal bir dosya değil", path)
		}
		if old, err = os.ReadFile(path); err != nil {
			return res, opErr("dosya okunamadı: %v", err)
		}
		if string(old) == string(data) {
			return res, nil
		}
		if res.BackupID, err = m.snapshotConfig(path, reason); err != nil {
			return res, err
		}
	}
	if err := replaceFile(path, data, mode, uid, gid); err != nil {
		return res, opErr("dosya yazılamadı: %v", err)
	}
	if err := m.verifyConfig(ctx, path); err != nil {
		if existed {
			ouid, ogid, ok := statOwner(st)
			if !ok {
				ouid, ogid = -1, -1
			}
			_ = replaceFile(path, old, st.Mode().Perm(), ouid, ogid)
		} else {
			_ = os.Remove(path)
		}
		_ = m.verifyConfig(ctx, path)
		return res, err
	}
	res.Changed = true
	return res, nil
}

// verifyConfig, dosyanın ait olduğu servisin yapılandırma testini çalıştırır.
func (m *Manager) verifyConfig(ctx context.Context, path string) error {
	switch {
	case within(m.nginxRoot(), path):
		if _, err := m.Resolve("nginx"); err != nil {
			return nil
		}
		t, err := m.loadNginx()
		if err != nil {
			return nil
		}
		if f, ok := t.files[path]; !ok || !f.loaded {
			return nil // Nginx bu dosyayı yüklemiyor
		}
		return m.testAndReload(ctx)
	case path == "/etc/ssh/sshd_config" || within("/etc/ssh/sshd_config.d", path):
		res, err := m.Run(ctx, 15*time.Second, "sshd", "-t")
		if err != nil {
			return opErr("sshd -t çalıştırılamadı, değişiklik geri alındı: %v", err)
		}
		if res.ExitCode != 0 {
			return opErr("SSH yapılandırma testi başarısız, değişiklik geri alındı:\n%s", strings.TrimSpace(res.Stderr))
		}
	case within("/etc/sudoers.d", path):
		res, err := m.Run(ctx, 15*time.Second, "visudo", "-c", "-q")
		if err != nil || res.ExitCode != 0 {
			return opErr("sudoers testi başarısız, değişiklik geri alındı: %s", strings.TrimSpace(res.Stderr+res.Stdout))
		}
	}
	return nil
}
