//go:build linux

package hosting

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"orion/agent/internal/config"
)

func rootLab(t *testing.T) (*Manager, string) {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Default()
	cfg.TrashDir = filepath.Join(dir, "trash")
	cfg.UploadDir = filepath.Join(dir, "panel", "uploads")
	work := filepath.Join(dir, "work")
	for _, d := range []string{cfg.UploadDir, work} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return NewManager(&cfg), work
}

func TestRootFSLifecycle(t *testing.T) {
	m, w := rootLab(t)
	ctx := context.Background()
	must := func(r RootResult, err error) RootResult {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	f := filepath.Join(w, "ğüş dosya.txt")
	must(m.RootWrite(ctx, RootWrite{Path: f, Content: "bir", Create: true}))
	if _, err := m.RootWrite(ctx, RootWrite{Path: f, Content: "x", Create: true}); err == nil {
		t.Fatal("var olan dosya oluşturulamamalı")
	}
	got, err := m.RootRead(RootRead{Path: f})
	if err != nil || got.Content != "bir" || !got.Editable {
		t.Fatalf("%+v %v", got, err)
	}
	must(m.RootWrite(ctx, RootWrite{Path: f, Content: "iki", SHA256: got.SHA256}))
	if _, err := m.RootWrite(ctx, RootWrite{Path: f, Content: "üç", SHA256: got.SHA256}); err == nil {
		t.Fatal("eski sürümle yazma reddedilmeli")
	}
	must(m.RootMkdir(filepath.Join(w, "d")))
	must(m.RootCopy(ctx, RootPaths{Paths: []string{f}, To: filepath.Join(w, "d")}))
	must(m.RootCopy(ctx, RootPaths{Paths: []string{filepath.Join(w, "d")}, To: filepath.Join(w, "e")}))
	if _, err := m.RootCopy(ctx, RootPaths{Paths: []string{filepath.Join(w, "d")}, To: filepath.Join(w, "d", "alt")}); err == nil {
		t.Fatal("kendi içine kopyalama reddedilmeli")
	}
	must(m.RootMove(ctx, RootPaths{Paths: []string{f}, To: filepath.Join(w, ".gizli")}))
	l, err := m.RootList(RootListRequest{Path: w})
	if err != nil || l.Total != 2 || l.HiddenCount != 1 {
		t.Fatalf("%+v %v", l, err)
	}
	if l, _ = m.RootList(RootListRequest{Path: w, Hidden: true, Limit: 1, Offset: 1}); l.Total != 3 || len(l.Entries) != 1 || l.Entries[0].Name != "e" {
		t.Fatalf("%+v", l)
	}
	must(m.RootChmod(ctx, RootPaths{Paths: []string{filepath.Join(w, "d")}, Mode: "750", Recursive: true}))
	if st, _ := os.Stat(filepath.Join(w, "d", "ğüş dosya.txt")); st.Mode().Perm() != 0o640 {
		t.Fatalf("dosya çalıştırılabilir olmamalı: %v", st.Mode())
	}
	if _, err := m.RootChmod(ctx, RootPaths{Paths: []string{filepath.Join(w, "d")}, Mode: "4755"}); err == nil {
		t.Fatal("setuid reddedilmeli")
	}
	zipf := filepath.Join(w, "a.zip")
	must(m.RootZip(ctx, RootPaths{Paths: []string{filepath.Join(w, "d")}, To: zipf}))
	if _, err := m.RootUnzip(ctx, zipf, w); err == nil {
		t.Fatal("var olanın üzerine açılmamalı")
	}
	must(m.RootDelete(ctx, RootPaths{Paths: []string{filepath.Join(w, "d")}}))
	must(m.RootUnzip(ctx, zipf, w))
	if b, _ := os.ReadFile(filepath.Join(w, "d", "ğüş dosya.txt")); string(b) != "iki" {
		t.Fatalf("%q", b)
	}
	tl, _ := m.TrashList()
	if len(tl) != 1 {
		t.Fatalf("%+v", tl)
	}
	if _, err := m.TrashRestore(tl[0].ID); err == nil {
		t.Fatal("var olanın üzerine geri yüklenmemeli")
	}
	must(m.RootDelete(ctx, RootPaths{Paths: []string{filepath.Join(w, "d")}, Permanent: true}))
	must(m.TrashRestore(tl[0].ID))
	if _, err := os.Stat(filepath.Join(w, "d")); err != nil {
		t.Fatal(err)
	}
	ents, _ := os.ReadDir(w)
	for _, e := range ents {
		if strings.HasPrefix(e.Name(), ".orion") {
			t.Fatalf("geçici dosya kaldı: %s", e.Name())
		}
	}
}

func TestRootFSRejects(t *testing.T) {
	m, w := rootLab(t)
	ctx := context.Background()
	for _, p := range []string{"", "etc", "/a/../etc", "/a\nb", "/x\x00"} {
		if _, err := m.RootList(RootListRequest{Path: p}); err == nil {
			t.Errorf("%q reddedilmeli", p)
		}
	}
	// Sembolik bağlantı üzerinden korunan yola ulaşma.
	link := filepath.Join(w, "l")
	if err := os.Symlink("/etc", link); err != nil {
		t.Fatal(err)
	}
	if _, err := m.RootRead(RootRead{Path: link + "/shadow"}); err == nil || !strings.Contains(err.Error(), "gizli") {
		t.Errorf("shadow okunmamalı: %v", err)
	}
	if _, err := m.RootDelete(ctx, RootPaths{Paths: []string{link + "/passwd"}}); err == nil {
		t.Error("passwd silinmemeli")
	}
	if _, err := m.RootCopy(ctx, RootPaths{Paths: []string{"/etc/shadow"}, To: filepath.Join(w, "s")}); err == nil {
		t.Error("shadow kopyalanmamalı")
	}
	if _, err := m.RootZip(ctx, RootPaths{Paths: []string{"/etc/shadow"}, To: filepath.Join(w, "s.zip")}); err == nil {
		t.Error("shadow arşivlenmemeli")
	}
	if _, err := os.Lstat(filepath.Join(w, "s.zip")); err == nil {
		t.Error("yarım arşiv kalmamalı")
	}
	// Bağlantının kendisi silinir, hedefi değil.
	if _, err := m.RootDelete(ctx, RootPaths{Paths: []string{link}, Permanent: true}); err != nil {
		t.Error(err)
	}
	if _, err := os.Stat("/etc/passwd"); err != nil {
		t.Fatal("hedef silinmemeli")
	}
	if _, err := m.RootUpload(ctx, RootUpload{Source: "/etc/shadow", Dir: w, Name: "x"}); err == nil {
		t.Error("yükleme kaynağı kısıtlı olmalı")
	}
	if _, err := m.RootUpload(ctx, RootUpload{Source: filepath.Join(m.Cfg.UploadDir, "up-1"), Dir: w, Name: "../x"}); err == nil {
		t.Error("ad kaçışı reddedilmeli")
	}
}

func TestRootReadChunks(t *testing.T) {
	m, w := rootLab(t)
	p := filepath.Join(w, "büyük.log")
	line := strings.Repeat("ş", 50) + "\n"
	if err := os.WriteFile(p, []byte(strings.Repeat(line, 40000)), 0o644); err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	var off int64
	for {
		r, err := m.RootRead(RootRead{Path: p, Offset: off, Limit: 1000003})
		if err != nil || r.Binary || r.Editable {
			t.Fatalf("%v %+v", err, r.Binary)
		}
		b.WriteString(r.Content)
		off = r.Offset + r.Length
		if off >= r.Size {
			break
		}
	}
	if b.String() != strings.Repeat(line, 40000) {
		t.Fatal("parçalar birleşince aynı içerik olmalı")
	}
	if r, _ := m.RootRead(RootRead{Path: p, Offset: -200}); r.Size-r.Offset > 200 || r.Length == 0 {
		t.Fatalf("%+v", r)
	}
}
