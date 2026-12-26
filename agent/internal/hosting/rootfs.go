package hosting

// Tüm sunucuyu kapsayan dosya yöneticisinin ortak türleri ve girdi doğrulaması.
// İşlemler rootfs_linux.go içindedir ve agent sürecinde (root) çalışır; bu yüzden her
// değişiklik önce guard.go'daki korumalardan geçer.

import (
	"path"
	"regexp"
	"strings"
	"time"
)

const (
	maxRootPage   = 1000
	maxRootDir    = 500000
	maxRootPaths  = 1000
	maxReadChunk  = MaxEditBytes
	maxFindResult = 500
)

// RootListRequest, dizin listeleme isteğidir. Arama, sıralama ve sayfalama sunucuda yapılır.
type RootListRequest struct {
	Path   string `json:"path"`
	Offset int    `json:"offset"`
	Limit  int    `json:"limit"`
	Query  string `json:"query"`
	// Sort: "name" (varsayılan), "size", "modTime".
	Sort   string `json:"sort"`
	Desc   bool   `json:"desc"`
	Hidden bool   `json:"hidden"`
}

// RootList, dizin listesinin bir sayfasıdır.
type RootList struct {
	Path     string    `json:"path"`
	RealPath string    `json:"realPath"`
	Entries  []FSEntry `json:"entries"`
	// Total: filtreye uyan öğe sayısı; HiddenCount: gizlenen "." ile başlayan öğe sayısı.
	Total       int     `json:"total"`
	HiddenCount int     `json:"hiddenCount"`
	Offset      int     `json:"offset"`
	Self        FSEntry `json:"self"`
	// Writable false ise panel bu dizinde değişiklik yapmaz; Reason nedenini açıklar.
	Writable bool   `json:"writable"`
	Reason   string `json:"reason,omitempty"`
	FreeByte uint64 `json:"freeBytes"`
}

// RootRead, dosyanın istenen parçasını okur.
type RootRead struct {
	Path   string `json:"path"`
	Offset int64  `json:"offset"`
	Limit  int64  `json:"limit"`
}

// RootFile, okunan dosya parçasıdır.
type RootFile struct {
	Path     string    `json:"path"`
	RealPath string    `json:"realPath"`
	Size     int64     `json:"size"`
	Offset   int64     `json:"offset"`
	Length   int64     `json:"length"`
	Binary   bool      `json:"binary"`
	Content  string    `json:"content"`
	SHA256   string    `json:"sha256,omitempty"`
	Mode     string    `json:"mode"`
	Octal    string    `json:"octal"`
	Owner    string    `json:"owner"`
	Group    string    `json:"group"`
	ModTime  time.Time `json:"modTime"`
	// Editable: dosya tamamı okundu ve panelden kaydedilebilir.
	Editable bool   `json:"editable"`
	Reason   string `json:"reason,omitempty"`
}

// RootWrite, metin dosyası kaydeder. SHA256, düzenlemeye başlanan sürümdür.
type RootWrite struct {
	Path    string `json:"path"`
	Content string `json:"content"`
	SHA256  string `json:"sha256"`
	Create  bool   `json:"create"`
}

// RootPaths, bir veya daha çok öğe üzerindeki işlemlerin parametreleridir.
type RootPaths struct {
	Paths     []string `json:"paths"`
	To        string   `json:"to"`
	Overwrite bool     `json:"overwrite"`
	Permanent bool     `json:"permanent"`
	Mode      string   `json:"mode"`
	Owner     string   `json:"owner"`
	Group     string   `json:"group"`
	Recursive bool     `json:"recursive"`
}

// RootUpload, API'nin geçici dizine bıraktığı dosyayı hedef dizine yerleştirir.
type RootUpload struct {
	Source    string `json:"source"`
	Dir       string `json:"dir"`
	Name      string `json:"name"`
	Overwrite bool   `json:"overwrite"`
}

// RootResult, değişiklik yapan işlemlerin özetidir.
type RootResult struct {
	OK       bool   `json:"ok"`
	Count    int    `json:"count"`
	Bytes    int64  `json:"bytes,omitempty"`
	Path     string `json:"path,omitempty"`
	SHA256   string `json:"sha256,omitempty"`
	BackupID string `json:"backupId,omitempty"`
}

// TrashItem, çöp kutusundaki bir öğedir.
type TrashItem struct {
	ID      string    `json:"id"`
	Path    string    `json:"path"`
	Type    string    `json:"type"`
	Size    int64     `json:"size"`
	Deleted time.Time `json:"deletedAt"`
}

// AccountNames, sahiplik seçimi için sistem kullanıcı ve gruplarıdır.
type AccountNames struct {
	Users  []string `json:"users"`
	Groups []string `json:"groups"`
}

// CleanAbs, kullanıcıdan gelen mutlak yolu doğrular ve normalleştirir.
func CleanAbs(p string) (string, error) {
	if len(p) == 0 || len(p) > 4096 {
		return "", opErr("geçersiz yol")
	}
	if p[0] != '/' {
		return "", opErr("yol / ile başlamalı: %q", p)
	}
	for _, r := range p {
		if r < 0x20 || r == 0x7f {
			return "", opErr("yol kontrol karakteri içeremez")
		}
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return "", opErr("yol \"..\" içeremez")
		}
		if len(seg) > 255 {
			return "", opErr("dosya adı çok uzun")
		}
	}
	return path.Clean(p), nil
}

// ValidName, tek bir dosya veya klasör adını doğrular.
func ValidName(n string) error {
	if n == "" || n == "." || n == ".." || len(n) > 255 || strings.Contains(n, "/") {
		return opErr("geçersiz ad: %q", n)
	}
	for _, r := range n {
		if r < 0x20 || r == 0x7f {
			return opErr("ad kontrol karakteri içeremez")
		}
	}
	return nil
}

var modeRe = regexp.MustCompile(`^[0-7]{3,4}$`)
