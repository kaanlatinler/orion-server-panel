//go:build linux

package hosting

import (
	"os"
	"path/filepath"
	"testing"

	"orion/agent/internal/config"
)

func TestReadSiteLogFollowAndSymlink(t *testing.T) {
	base := t.TempDir()
	cfg := config.Default()
	cfg.SiteRoots = []string{base}
	m := NewManager(&cfg)
	root := filepath.Join(base, "example.com")
	if err := os.MkdirAll(filepath.Join(root, "logs"), 0o750); err != nil {
		t.Fatal(err)
	}
	logf := filepath.Join(root, "logs", "error.log")
	if err := os.WriteFile(logf, []byte("2026/12/19 10:00:00 [error] 1#1: a\n2026/12/19 10:00:01 [warn] 1#1: b\npartial"), 0o640); err != nil {
		t.Fatal(err)
	}
	r, err := m.ReadSiteLog("example.com", root, SiteLogQuery{File: "error"})
	if err != nil || len(r.Lines) != 2 || !r.Exists {
		t.Fatalf("ilk okuma: %+v %v", r, err)
	}
	f, _ := os.OpenFile(logf, os.O_APPEND|os.O_WRONLY, 0)
	_, _ = f.WriteString(" line\n2026/12/19 10:00:02 [error] 1#1: c\n")
	f.Close()
	r2, err := m.ReadSiteLog("example.com", root, SiteLogQuery{File: "error", Offset: r.Offset, Inode: r.Inode})
	if err != nil || len(r2.Lines) != 2 || r2.Lines[0].Text != "partial line" || r2.Rotated {
		t.Fatalf("takip: %+v %v", r2, err)
	}
	r3, _ := m.ReadSiteLog("example.com", root, SiteLogQuery{File: "error", Offset: r2.Offset, Inode: r2.Inode})
	if len(r3.Lines) != 0 {
		t.Fatalf("yeni satır yokken: %+v", r3)
	}
	// Döndürme: dosya küçülürse baştan okunur.
	_ = os.WriteFile(logf, []byte("2026/12/19 11:00:00 [error] 1#1: new\n"), 0o640)
	r4, _ := m.ReadSiteLog("example.com", root, SiteLogQuery{File: "error", Offset: r2.Offset, Inode: r2.Inode})
	if !r4.Rotated || len(r4.Lines) != 1 {
		t.Fatalf("döndürme: %+v", r4)
	}
	// Sembolik bağlantı okunmaz.
	_ = os.Remove(logf)
	_ = os.Symlink("/etc/passwd", logf)
	if _, err := m.ReadSiteLog("example.com", root, SiteLogQuery{File: "error"}); err == nil {
		t.Fatal("sembolik bağlantı okundu")
	}
	if _, err := m.ReadSiteLog("example.com", root, SiteLogQuery{File: "../../etc/passwd"}); err == nil {
		t.Fatal("serbest dosya adı kabul edildi")
	}
	if _, err := m.ReadSiteLog("other.com", root, SiteLogQuery{File: "error"}); err == nil {
		t.Fatal("yanlış kök kabul edildi")
	}
}
