package hosting

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"orion/agent/internal/execx"
)

var (
	gitURLRe    = regexp.MustCompile(`^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?/[A-Za-z0-9._~%/+-]+$`)
	gitBranchRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$`)
	gitUserRe   = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)
)

// GitParams, Git kaynağıdır. Token yalnızca bu işlem süresince ortam değişkeninde tutulur, diske yazılmaz.
type GitParams struct {
	URL      string `json:"url"`
	Branch   string `json:"branch"`
	Username string `json:"username,omitempty"`
	Token    string `json:"token,omitempty"`
}

// InstallParams, bağımlılık kurulum adımlarıdır (dosya varsa çalışır).
type InstallParams struct {
	Composer bool `json:"composer"`
	Npm      bool `json:"npm"`
	Pip      bool `json:"pip"`
}

// DeployParams, site.deploy parametreleridir.
type DeployParams struct {
	Name     string `json:"name"`
	RootPath string `json:"rootPath"`
	AppDir   string `json:"appDir"`
	// Runtime: uygulama çalışma ortamı ("node:22", "python:3.12") veya PHP ("php:8.3") ya da boş.
	Runtime string `json:"runtime"`
	// NodeRuntime: static/PHP sitelerinde npm derlemesi için Node.js (boş olabilir).
	NodeRuntime   string            `json:"nodeRuntime"`
	Git           *GitParams        `json:"git"`
	Install       InstallParams     `json:"install"`
	BuildCommands [][]string        `json:"buildCommands"`
	Env           map[string]string `json:"env"`
	RestartApp    bool              `json:"restartApp"`
}

// DeployResult, dağıtım sonucudur.
type DeployResult struct {
	Commit  string `json:"commit,omitempty"`
	Message string `json:"message,omitempty"`
}

func (p *DeployParams) validate(m *Manager) error {
	if !ValidHostname(p.Name) {
		return fmt.Errorf("geçersiz alan adı: %q", p.Name)
	}
	if _, err := RootFor(m.Cfg.SiteRoots, p.Name, p.RootPath); err != nil {
		return err
	}
	if err := CleanUnder(p.RootPath, p.AppDir); err != nil || p.AppDir == p.RootPath {
		return fmt.Errorf("uygulama dizini site kökü altında bir klasör olmalı")
	}
	rel, _ := filepath.Rel(p.RootPath, p.AppDir)
	switch strings.SplitN(rel, "/", 2)[0] {
	case "logs", ".home", "tmp", "venv":
		return fmt.Errorf("uygulama dizini %s olamaz", rel)
	}
	if g := p.Git; g != nil {
		if len(g.URL) > 512 || !gitURLRe.MatchString(g.URL) || strings.Contains(g.URL, "..") {
			return fmt.Errorf("Git adresi https://sunucu/kullanici/depo biçiminde olmalı (kullanıcı adı/parola içermemeli)")
		}
		if !gitBranchRe.MatchString(g.Branch) || strings.Contains(g.Branch, "..") || strings.HasSuffix(g.Branch, ".lock") || strings.HasSuffix(g.Branch, "/") {
			return fmt.Errorf("geçersiz dal adı: %q", g.Branch)
		}
		if g.Username != "" && !gitUserRe.MatchString(g.Username) {
			return fmt.Errorf("geçersiz Git kullanıcı adı")
		}
		if len(g.Token) > 512 || strings.ContainsAny(g.Token, "\x00\r\n ") {
			return fmt.Errorf("geçersiz erişim token'ı")
		}
	}
	if len(p.BuildCommands) > 20 {
		return fmt.Errorf("en fazla 20 derleme komutu tanımlanabilir")
	}
	for _, c := range p.BuildCommands {
		if err := validateArgs(c); err != nil {
			return fmt.Errorf("derleme komutu: %v", err)
		}
	}
	return validateEnv(p.Env)
}

// toolset, adım komutlarında kullanılabilecek programlardır.
type toolset struct {
	m        *Manager
	p        *DeployParams
	node     *Runtime
	python   *Runtime
	phpVer   string
	pathDirs []string
}

func (m *Manager) newToolset(ctx context.Context, p *DeployParams) (*toolset, error) {
	t := &toolset{m: m, p: p}
	kind, ver, _ := strings.Cut(p.Runtime, ":")
	switch kind {
	case "":
	case "php":
		if !phpVersionRe.MatchString(ver) {
			return nil, opErr("geçersiz PHP sürümü: %q", ver)
		}
		t.phpVer = ver
	case "node", "python":
		rt, err := m.runtimeByID(ctx, p.Runtime)
		if err != nil {
			return nil, err
		}
		if kind == "node" {
			t.node = &rt
		} else {
			t.python = &rt
		}
	default:
		return nil, opErr("geçersiz çalışma ortamı: %q", p.Runtime)
	}
	if t.node == nil && p.NodeRuntime != "" {
		rt, err := m.runtimeByID(ctx, p.NodeRuntime)
		if err != nil || rt.Kind != "node" {
			return nil, opErr("derleme için Node.js bulunamadı: %s", p.NodeRuntime)
		}
		t.node = &rt
	}
	if t.python != nil {
		t.pathDirs = append(t.pathDirs, filepath.Join(p.RootPath, "venv", "bin"))
	}
	if t.node != nil {
		t.pathDirs = append(t.pathDirs, filepath.Join(p.AppDir, "node_modules", ".bin"), t.node.BinDir)
	}
	t.pathDirs = append(t.pathDirs, "/usr/local/bin", "/usr/bin", "/bin")
	return t, nil
}

// resolve, bir derleme komutunu çalıştırılabilir mutlak yol + argümanlara çevirir.
func (t *toolset) resolve(argv []string) (string, []string, error) {
	exe := argv[0]
	switch {
	case exe == "composer":
		php, err := t.phpBinary()
		if err != nil {
			return "", nil, err
		}
		composer, err := t.m.Resolve("composer")
		if err != nil {
			return "", nil, opErr("Composer kurulu değil. Kurmak için: sudo apt install composer")
		}
		return php, append([]string{composer}, argv[1:]...), nil
	case exe == "php":
		php, err := t.phpBinary()
		return php, argv[1:], err
	case t.node != nil && (exe == "node" || exe == "npm" || exe == "npx" || exe == "yarn" || exe == "pnpm" || exe == "corepack"):
		p, err := resolveExe(*t.node, t.p.RootPath, t.p.AppDir, exe)
		return p, argv[1:], err
	case t.python != nil:
		p, err := resolveExe(*t.python, t.p.RootPath, t.p.AppDir, exe)
		return p, argv[1:], err
	case t.node != nil:
		p, err := resolveExe(*t.node, t.p.RootPath, t.p.AppDir, exe)
		return p, argv[1:], err
	case strings.Contains(exe, "/"):
		p, err := resolveExe(Runtime{}, t.p.RootPath, t.p.AppDir, exe)
		return p, argv[1:], err
	}
	return "", nil, opErr("%q komutuna izin verilmiyor. Kullanılabilenler: composer, php, npm, npx, node, yarn, pnpm, venv içindeki programlar veya uygulama dizinindeki betikler", exe)
}

func (t *toolset) phpBinary() (string, error) {
	if t.phpVer != "" {
		if p, err := t.m.Resolve("php" + t.phpVer); err == nil {
			return p, nil
		}
		return "", opErr("PHP %s komut satırı (php%s-cli) kurulu değil", t.phpVer, t.phpVer)
	}
	for _, p := range []string{"/usr/bin/php"} {
		if _, err := os.Stat(p); err == nil {
			return p, nil
		}
	}
	return "", opErr("PHP komut satırı kurulu değil")
}

func (t *toolset) env(extra map[string]string) []string {
	env := []string{
		"HOME=" + HomeDir(t.p.RootPath),
		"PATH=" + strings.Join(t.pathDirs, ":"),
		"LANG=C.UTF-8",
		"CI=1",
		"TMPDIR=" + TmpDir(t.p.RootPath),
		"COMPOSER_HOME=" + filepath.Join(HomeDir(t.p.RootPath), ".composer"),
		"npm_config_update_notifier=false",
		"npm_config_fund=false",
	}
	if t.python != nil {
		env = append(env, "VIRTUAL_ENV="+filepath.Join(t.p.RootPath, "venv"), "PIP_DISABLE_PIP_VERSION_CHECK=1")
	}
	keys := make([]string, 0, len(t.p.Env))
	for k := range t.p.Env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		env = append(env, k+"="+t.p.Env[k])
	}
	for k, v := range extra {
		env = append(env, k+"="+v)
	}
	return env
}

// Deploy, site.deploy işini arka planda başlatır.
func (m *Manager) Deploy(p DeployParams) (string, error) {
	if err := p.validate(m); err != nil {
		return "", opErr("%v", err)
	}
	return m.Jobs.Start("deploy", p.Name, 45*time.Minute, func(ctx context.Context, j *Job) (any, error) {
		return m.runDeploy(ctx, j, &p)
	})
}

func (m *Manager) runDeploy(ctx context.Context, j *Job, p *DeployParams) (DeployResult, error) {
	res := DeployResult{}
	j.Logf("Dağıtım başladı: %s", p.Name)
	id, err := func() (SiteIdentity, error) {
		m.mu.Lock()
		defer m.mu.Unlock()
		id, err := m.Identity(ctx, p.Name, p.RootPath)
		if err != nil {
			return id, err
		}
		if err := m.siteLayout(p.RootPath, id); err != nil {
			return id, err
		}
		return id, mkdirAllAs(p.RootPath, p.AppDir, id)
	}()
	if err != nil {
		return res, err
	}
	t, err := m.newToolset(ctx, p)
	if err != nil {
		return res, err
	}
	run := func(label, exe string, args []string, dir string, extra map[string]string, timeout time.Duration) error {
		j.Logf("$ %s", label)
		code, err := execx.RunAs(ctx, execx.RunAsOptions{
			Exe: exe, Args: args, Dir: dir, Env: t.env(extra), As: execx.Identity{UID: id.UID, GID: id.GID},
			Timeout: timeout, Output: j,
		})
		if err != nil {
			return opErr("%s: %v", label, err)
		}
		if code != 0 {
			return opErr("%s başarısız oldu (çıkış kodu %d)", label, code)
		}
		return nil
	}

	// 1) Git
	if g := p.Git; g != nil {
		git, err := m.Resolve("git")
		if err != nil {
			return res, opErr("git kurulu değil: sudo apt install git")
		}
		extra := map[string]string{"GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_NOSYSTEM": "1", "GIT_ASKPASS": "/bin/false"}
		if g.Token != "" {
			user := g.Username
			if user == "" {
				user = "x-access-token"
			}
			cred := base64.StdEncoding.EncodeToString([]byte(user + ":" + g.Token))
			extra["GIT_CONFIG_COUNT"] = "1"
			extra["GIT_CONFIG_KEY_0"] = "http.extraHeader"
			extra["GIT_CONFIG_VALUE_0"] = "Authorization: Basic " + cred
		}
		if _, err := os.Stat(filepath.Join(p.AppDir, ".git")); err == nil {
			if err := run("git remote set-url origin "+g.URL, git, []string{"remote", "set-url", "origin", g.URL}, p.AppDir, extra, time.Minute); err != nil {
				return res, err
			}
			ref := "+refs/heads/" + g.Branch + ":refs/remotes/origin/" + g.Branch
			if err := run("git fetch origin "+g.Branch, git, []string{"fetch", "--depth", "50", "--prune", "origin", ref}, p.AppDir, extra, 10*time.Minute); err != nil {
				return res, opErr("%v. Depo adresi, dal adı ve erişim token'ını kontrol edin.", err)
			}
			if err := run("git checkout "+g.Branch, git, []string{"checkout", "--force", "-B", g.Branch, "refs/remotes/origin/" + g.Branch}, p.AppDir, extra, 5*time.Minute); err != nil {
				return res, err
			}
		} else {
			if err := clearForClone(p.AppDir); err != nil {
				return res, err
			}
			if err := run("git clone "+g.URL, git, []string{"clone", "--branch", g.Branch, "--single-branch", "--depth", "50", "--", g.URL, "."}, p.AppDir, extra, 15*time.Minute); err != nil {
				return res, opErr("%v. Depo adresi, dal adı ve (özel depoysa) erişim token'ını kontrol edin.", err)
			}
		}
		var out strings.Builder
		if code, err := execx.RunAs(ctx, execx.RunAsOptions{Exe: git, Args: []string{"log", "-1", "--format=%H%n%s"}, Dir: p.AppDir, Env: t.env(extra), As: execx.Identity{UID: id.UID, GID: id.GID}, Timeout: time.Minute, Output: &out}); err == nil && code == 0 {
			lines := strings.SplitN(strings.TrimSpace(out.String()), "\n", 2)
			res.Commit = lines[0]
			if len(lines) > 1 {
				res.Message = lines[1]
			}
			j.Logf("Commit: %s %s", shortSHA(res.Commit), res.Message)
		}
	}

	// 2) Bağımlılıklar
	exists := func(f string) bool { _, err := os.Stat(filepath.Join(p.AppDir, f)); return err == nil }
	if p.Install.Composer && exists("composer.json") {
		exe, args, err := t.resolve([]string{"composer", "install", "--no-dev", "--optimize-autoloader", "--no-interaction", "--no-progress"})
		if err != nil {
			return res, err
		}
		if err := run("composer install --no-dev --optimize-autoloader", exe, args, p.AppDir, nil, 20*time.Minute); err != nil {
			return res, err
		}
	}
	if p.Install.Npm && exists("package.json") {
		if t.node == nil {
			return res, opErr("package.json bulundu ancak Node.js sürümü seçilmedi")
		}
		cmd := []string{"npm", "install", "--no-audit"}
		if exists("package-lock.json") {
			cmd = []string{"npm", "ci", "--no-audit"}
		}
		exe, args, err := t.resolve(cmd)
		if err != nil {
			return res, err
		}
		if err := run(strings.Join(cmd, " "), exe, args, p.AppDir, nil, 20*time.Minute); err != nil {
			return res, err
		}
	}
	if t.python != nil {
		venvPy := filepath.Join(p.RootPath, "venv", "bin", "python")
		if _, err := os.Stat(venvPy); err != nil {
			venv := filepath.Join(p.RootPath, "venv")
			if err := mkdirAllAs(p.RootPath, venv, id); err != nil {
				return res, err
			}
			sysPy := filepath.Join(t.python.BinDir, "python"+t.python.ID[len("python:"):])
			if err := run("python -m venv venv", sysPy, []string{"-m", "venv", venv}, p.RootPath, nil, 5*time.Minute); err != nil {
				return res, opErr("%v. Debian/Ubuntu'da gerekli paket: sudo apt install python%s-venv", err, t.python.ID[len("python:"):])
			}
		}
		if p.Install.Pip && exists("requirements.txt") {
			pip := filepath.Join(p.RootPath, "venv", "bin", "pip")
			if err := run("pip install -r requirements.txt", pip, []string{"install", "-r", "requirements.txt"}, p.AppDir, nil, 30*time.Minute); err != nil {
				return res, err
			}
		}
	}

	// 3) Derleme komutları
	for _, c := range p.BuildCommands {
		exe, args, err := t.resolve(c)
		if err != nil {
			return res, err
		}
		if err := run(strings.Join(c, " "), exe, args, p.AppDir, nil, 30*time.Minute); err != nil {
			return res, err
		}
	}

	// 4) Uygulamayı yeniden başlat
	if p.RestartApp {
		unit := UnitName(p.Name)
		if _, err := os.Stat(m.unitPath(unit)); err == nil {
			j.Logf("$ systemctl restart %s", unit)
			if err := requireSystemd(); err != nil {
				return res, err
			}
			if err := m.systemctl(ctx, "restart", unit+".service"); err != nil {
				return res, err
			}
			time.Sleep(2 * time.Second)
			if !m.unitActive(ctx, unit) {
				logs, _ := m.AppLogs(ctx, p.Name, 30)
				j.Logf("Uygulama başlatıldıktan sonra çalışmıyor. Son günlük satırları:\n%s", logs)
				return res, opErr("uygulama başlatılamadı; günlükleri kontrol edin")
			}
		}
	}
	j.Logf("Kaynak ve derleme adımları tamamlandı.")
	return res, nil
}

// clearForClone, klonlama için dizinin boş olmasını sağlar. Yalnızca Orion'un yer tutucu sayfası varsa kaldırılır.
func clearForClone(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return opErr("dizin okunamadı: %v", err)
	}
	if len(entries) == 1 && entries[0].Name() == "index.html" {
		p := filepath.Join(dir, "index.html")
		f, err := os.Open(p)
		if err == nil {
			head := make([]byte, 2048)
			n, _ := io.ReadFull(f, head)
			_ = f.Close()
			if strings.Contains(string(head[:n]), "Orion Server Panel ile yayında") {
				return os.Remove(p)
			}
		}
	}
	if len(entries) > 0 {
		return opErr("%s boş değil. Git ile yayınlamak için boş bir dizin seçin veya mevcut dosyaları kaldırın.", dir)
	}
	return nil
}

func shortSHA(s string) string {
	if len(s) > 8 {
		return s[:8]
	}
	return s
}
