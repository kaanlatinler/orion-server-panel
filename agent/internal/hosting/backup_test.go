package hosting

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"orion/agent/internal/config"
)

func TestBackupPathAndVerify(t *testing.T) {
	cfg := config.Default()
	cfg.BackupDir = t.TempDir()
	m := NewManager(&cfg)
	for _, bad := range [][2]string{{"files", "../../etc/passwd"}, {"files", "cABC"}, {"etc", "cabcdefghijklmnopqrstuvw"}, {"database", ""}} {
		if _, err := m.BackupPath(bad[0], bad[1]); err == nil {
			t.Fatalf("geçersiz yedek yolu kabul edildi: %v", bad)
		}
	}
	p, err := m.BackupPath("database", "cabcdefghijklmnopqrstuvw")
	if err != nil || p != filepath.Join(cfg.BackupDir, "cabcdefghijklmnopqrstuvw.sql.gz") {
		t.Fatalf("yol: %s %v", p, err)
	}
	tmp := p + ".part"
	if err := os.WriteFile(tmp, []byte("veri"), 0o644); err != nil {
		t.Fatal(err)
	}
	info, err := finalize(tmp, p)
	if err != nil || info.Size != 4 || len(info.SHA256) != 64 {
		t.Fatalf("finalize: %+v %v", info, err)
	}
	if st, _ := os.Stat(p); st.Mode().Perm() != 0o600 {
		t.Fatalf("izin 0600 değil: %v", st.Mode())
	}
	if err := verifyBackup(p, info.SHA256); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(p, []byte("degisti"), 0o600)
	if err := verifyBackup(p, info.SHA256); err == nil || !strings.Contains(err.Error(), "sağlama") {
		t.Fatalf("değiştirilmiş yedek kabul edildi: %v", err)
	}
	if err := verifyBackup(p, ""); err == nil {
		t.Fatal("boş sağlama toplamı kabul edildi")
	}
	if err := m.DeleteBackup("database", "cabcdefghijklmnopqrstuvw"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatal("yedek silinmedi")
	}
}
