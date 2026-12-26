package hosting

// Yapılandırma geçmişi: panel, sunucudaki bir yapılandırma dosyasını değiştirmeden veya
// kaldırmadan önce o anki halini BackupDir'in yanındaki "config" dizinine kopyalar.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

const (
	maxConfigSnapshots     = 1000
	maxConfigSnapshotBytes = 16 << 20
)

var snapshotIDRe = regexp.MustCompile(`^[0-9]{8}-[0-9]{6}-[0-9a-f]{12}$`)

// ConfigSnapshot, bir dosyanın değişiklikten önceki kopyasıdır.
type ConfigSnapshot struct {
	ID     string    `json:"id"`
	Path   string    `json:"path"`
	Reason string    `json:"reason"`
	Size   int64     `json:"size"`
	SHA256 string    `json:"sha256"`
	Mode   uint32    `json:"mode"`
	UID    int       `json:"uid"`
	GID    int       `json:"gid"`
	Time   time.Time `json:"time"`
}

func (m *Manager) configSnapshotDir() string {
	return filepath.Join(filepath.Dir(m.Cfg.BackupDir), "config")
}

func sha256Hex(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// snapshotConfig, path dosyasının kopyasını saklar. Dosya yoksa hiçbir şey yapmaz.
// Kopya alınamazsa hata döner; çağıran değişikliği yapmamalıdır.
func (m *Manager) snapshotConfig(path, reason string) (string, error) {
	st, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return "", nil
	}
	if err != nil {
		return "", opErr("yedek alınamadı, değişiklik yapılmadı: %v", err)
	}
	if !st.Mode().IsRegular() {
		return "", opErr("%s normal bir dosya değil", path)
	}
	if st.Size() > maxConfigSnapshotBytes {
		return "", opErr("%s yapılandırma yedeği için çok büyük", path)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", opErr("yedek alınamadı, değişiklik yapılmadı: %v", err)
	}
	uid, gid, ok := statOwner(st)
	if !ok {
		uid, gid = -1, -1
	}
	now := time.Now().UTC()
	s := ConfigSnapshot{
		ID: now.Format("20060102-150405") + "-" + randomHex(6), Path: path, Reason: reason, Size: int64(len(data)),
		SHA256: sha256Hex(data), Mode: uint32(st.Mode().Perm()), UID: uid, GID: gid, Time: now,
	}
	dir := filepath.Join(m.configSnapshotDir(), s.ID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", opErr("yedek dizini oluşturulamadı, değişiklik yapılmadı: %v", err)
	}
	meta, _ := json.Marshal(s)
	if err := os.WriteFile(filepath.Join(dir, "content"), data, 0o600); err != nil {
		return "", opErr("yedek yazılamadı, değişiklik yapılmadı: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "meta.json"), meta, 0o600); err != nil {
		return "", opErr("yedek yazılamadı, değişiklik yapılmadı: %v", err)
	}
	m.pruneSnapshots()
	return s.ID, nil
}

func (m *Manager) pruneSnapshots() {
	entries, err := os.ReadDir(m.configSnapshotDir())
	if err != nil || len(entries) <= maxConfigSnapshots {
		return
	}
	for _, e := range entries[:len(entries)-maxConfigSnapshots] { // ReadDir ada (zamana) göre sıralı
		if snapshotIDRe.MatchString(e.Name()) {
			_ = os.RemoveAll(filepath.Join(m.configSnapshotDir(), e.Name()))
		}
	}
}

func (m *Manager) readSnapshot(id string) (ConfigSnapshot, error) {
	var s ConfigSnapshot
	if !snapshotIDRe.MatchString(id) {
		return s, opErr("geçersiz yedek kimliği")
	}
	b, err := os.ReadFile(filepath.Join(m.configSnapshotDir(), id, "meta.json"))
	if err != nil {
		return s, opErr("yapılandırma yedeği bulunamadı")
	}
	if err := json.Unmarshal(b, &s); err != nil || s.ID != id {
		return s, opErr("yapılandırma yedeği bozuk")
	}
	return s, nil
}

// ConfigSnapshots, saklanan yapılandırma kopyalarını yeniden eskiye listeler.
func (m *Manager) ConfigSnapshots(path string, limit int) ([]ConfigSnapshot, error) {
	if limit <= 0 || limit > maxConfigSnapshots {
		limit = 200
	}
	out := []ConfigSnapshot{}
	entries, err := os.ReadDir(m.configSnapshotDir())
	if os.IsNotExist(err) {
		return out, nil
	}
	if err != nil {
		return nil, opErr("yapılandırma yedekleri okunamadı: %v", err)
	}
	for _, e := range entries {
		s, err := m.readSnapshot(e.Name())
		if err != nil || (path != "" && s.Path != path) {
			continue
		}
		out = append(out, s)
	}
	// Kimlik saniye hassasiyetinde; aynı saniyedeki kopyalar kayıt zamanına göre sıralanır.
	sort.SliceStable(out, func(i, j int) bool { return out[i].Time.After(out[j].Time) })
	return out[:min(len(out), limit)], nil
}

// SnapshotContent, saklanan kopyanın içeriğidir.
type SnapshotContent struct {
	ConfigSnapshot
	Content string `json:"content"`
}

func (m *Manager) snapshotBytes(id string) (ConfigSnapshot, []byte, error) {
	s, err := m.readSnapshot(id)
	if err != nil {
		return s, nil, err
	}
	data, err := os.ReadFile(filepath.Join(m.configSnapshotDir(), id, "content"))
	if err != nil {
		return s, nil, opErr("yapılandırma yedeği okunamadı: %v", err)
	}
	if sha256Hex(data) != s.SHA256 {
		return s, nil, opErr("yapılandırma yedeğinin özeti eşleşmiyor; dosya bozulmuş")
	}
	return s, data, nil
}

// ReadSnapshot, kopyanın içeriğini döndürür (gizli dosyaların içeriği verilmez).
func (m *Manager) ReadSnapshot(id string) (SnapshotContent, error) {
	s, data, err := m.snapshotBytes(id)
	if err != nil {
		return SnapshotContent{}, err
	}
	if err := m.guard(s.Path, guardRead); err != nil {
		return SnapshotContent{}, err
	}
	return SnapshotContent{ConfigSnapshot: s, Content: strings.ToValidUTF8(string(data), "\uFFFD")}, nil
}

// replaceFile, dosyayı aynı dizinde geçici dosya + rename ile değiştirir; izin ve sahipliği korur.
func replaceFile(path string, data []byte, mode fs.FileMode, uid, gid int) error {
	tmp := path + ".orion-tmp-" + randomHex(6)
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY|syscallNoFollow, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil && uid >= 0 && os.Geteuid() == 0 {
		err = f.Chown(uid, gid)
	}
	if err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		_ = os.Remove(tmp)
	}
	return err
}
