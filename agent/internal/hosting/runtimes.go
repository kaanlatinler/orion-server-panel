package hosting

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Runtime, bir uygulamanın çalışma ortamıdır: "node:22" (panelin kurduğu), "node:system", "python:3.12".
type Runtime struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Version string `json:"version"`
	Label   string `json:"label"`
	BinDir  string `json:"binDir"`
	Managed bool   `json:"managed"`
}

var systemNodePaths = []string{"/usr/bin/node", "/usr/local/bin/node"}

func binaryVersion(ctx context.Context, bin string, args ...string) string {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	out, err := cmd.CombinedOutput()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// Runtimes, kullanılabilir Node.js ve Python sürümlerini listeler.
func (m *Manager) Runtimes(ctx context.Context) []Runtime {
	out := []Runtime{}
	nodeRoot := filepath.Join(m.Cfg.RuntimesDir, "node")
	if entries, err := os.ReadDir(nodeRoot); err == nil {
		for _, e := range entries {
			major, err := strconv.Atoi(e.Name())
			if err != nil || !e.IsDir() {
				continue
			}
			bin := filepath.Join(nodeRoot, e.Name(), "bin")
			if _, err := os.Stat(filepath.Join(bin, "node")); err != nil {
				continue
			}
			v, _ := os.ReadFile(filepath.Join(nodeRoot, e.Name(), ".version"))
			out = append(out, Runtime{ID: fmt.Sprintf("node:%d", major), Kind: "node", Version: strings.TrimSpace(string(v)), Label: fmt.Sprintf("Node.js %d", major), BinDir: bin, Managed: true})
		}
	}
	for _, p := range systemNodePaths {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			v := binaryVersion(ctx, p, "--version")
			out = append(out, Runtime{ID: "node:system", Kind: "node", Version: strings.TrimPrefix(v, "v"), Label: "Node.js (sistem) " + v, BinDir: filepath.Dir(p)})
			break
		}
	}
	for minor := 30; minor >= 6; minor-- {
		v := fmt.Sprintf("3.%d", minor)
		bin, err := m.Resolve("python" + v)
		if err != nil {
			continue
		}
		full := strings.TrimPrefix(binaryVersion(ctx, bin, "--version"), "Python ")
		out = append(out, Runtime{ID: "python:" + v, Kind: "python", Version: full, Label: "Python " + v, BinDir: filepath.Dir(bin)})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Kind < out[j].Kind })
	return out
}

// runtimeByID, uygulama için çalışma ortamını bulur.
func (m *Manager) runtimeByID(ctx context.Context, id string) (Runtime, error) {
	for _, r := range m.Runtimes(ctx) {
		if r.ID == id {
			return r, nil
		}
	}
	return Runtime{}, opErr("çalışma ortamı bulunamadı: %s (Uygulamalar > Çalışma ortamları bölümünden kurun)", id)
}

// InstallNode, nodejs.org'dan resmi Node.js sürümünü indirir, SHA-256 ile doğrular ve RuntimesDir/node/<major> altına kurar.
func (m *Manager) InstallNode(ctx context.Context, j *Job, major int) (any, error) {
	if major < 18 || major > 40 {
		return nil, opErr("desteklenmeyen Node.js ana sürümü: %d", major)
	}
	arch := map[string]string{"amd64": "x64", "arm64": "arm64"}[runtime.GOARCH]
	if arch == "" {
		return nil, opErr("bu işlemci mimarisi desteklenmiyor: %s", runtime.GOARCH)
	}
	base := fmt.Sprintf("%s/latest-v%d.x/", strings.TrimRight(m.Cfg.NodeDistURL, "/"), major)
	client := &http.Client{Timeout: 10 * time.Minute}

	j.Logf("Sürüm listesi alınıyor: %sSHASUMS256.txt", base)
	sums, err := httpGetSmall(ctx, client, base+"SHASUMS256.txt")
	if err != nil {
		return nil, err
	}
	var file, want string
	sc := bufio.NewScanner(strings.NewReader(sums))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 2 && strings.HasPrefix(f[1], "node-v") && strings.HasSuffix(f[1], "-linux-"+arch+".tar.xz") {
			want, file = f[0], f[1]
		}
	}
	if file == "" {
		return nil, opErr("Node.js %d için linux-%s paketi bulunamadı", major, arch)
	}
	version := strings.TrimSuffix(strings.TrimPrefix(file, "node-"), "-linux-"+arch+".tar.xz")

	tmpRoot := filepath.Join(m.Cfg.RuntimesDir, ".tmp")
	if err := os.MkdirAll(tmpRoot, 0o755); err != nil {
		return nil, opErr("geçici dizin oluşturulamadı: %v", err)
	}
	work, err := os.MkdirTemp(tmpRoot, "node-")
	if err != nil {
		return nil, opErr("geçici dizin oluşturulamadı: %v", err)
	}
	defer os.RemoveAll(work)

	archive := filepath.Join(work, "node.tar.xz")
	j.Logf("İndiriliyor: %s", file)
	got, err := httpDownload(ctx, client, base+file, archive)
	if err != nil {
		return nil, err
	}
	if got != want {
		return nil, opErr("SHA-256 doğrulaması başarısız (beklenen %s, bulunan %s); dosya kurulmadı", want, got)
	}
	j.Logf("SHA-256 doğrulandı: %s", got)

	extract := filepath.Join(work, "node")
	if err := os.Mkdir(extract, 0o755); err != nil {
		return nil, opErr("%v", err)
	}
	res, err := m.Run(ctx, 5*time.Minute, "tar", "-xJf", archive, "-C", extract, "--strip-components=1", "--no-same-owner", "--no-same-permissions")
	if err != nil {
		return nil, opErr("arşiv açılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		return nil, opErr("arşiv açılamadı: %s", strings.TrimSpace(res.Stderr))
	}
	if err := os.WriteFile(filepath.Join(extract, ".version"), []byte(strings.TrimPrefix(version, "v")+"\n"), 0o644); err != nil {
		return nil, opErr("%v", err)
	}
	// Corepack ile yarn/pnpm kısayolları.
	_ = os.Chmod(extract, 0o755)

	dest := filepath.Join(m.Cfg.RuntimesDir, "node", strconv.Itoa(major))
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return nil, opErr("%v", err)
	}
	if _, err := os.Stat(dest); err == nil {
		old := filepath.Join(work, "old")
		if err := os.Rename(dest, old); err != nil {
			return nil, opErr("eski sürüm taşınamadı: %v", err)
		}
	}
	if err := os.Rename(extract, dest); err != nil {
		return nil, opErr("kurulum tamamlanamadı: %v", err)
	}
	j.Logf("Node.js %s kuruldu: %s", version, dest)
	return map[string]string{"id": fmt.Sprintf("node:%d", major), "version": strings.TrimPrefix(version, "v")}, nil
}

func httpGetSmall(ctx context.Context, c *http.Client, url string) (string, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	resp, err := c.Do(req)
	if err != nil {
		return "", opErr("indirilemedi (%s): %v", url, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", opErr("indirilemedi (%s): HTTP %d", url, resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return string(b), err
}

func httpDownload(ctx context.Context, c *http.Client, url, dest string) (string, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	resp, err := c.Do(req)
	if err != nil {
		return "", opErr("indirilemedi: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", opErr("indirilemedi: HTTP %d", resp.StatusCode)
	}
	f, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return "", opErr("%v", err)
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(resp.Body, 200<<20)); err != nil {
		return "", opErr("indirme yarıda kaldı: %v", err)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
