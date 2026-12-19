package hosting

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"text/template"
	"time"
)

var (
	envKeyRe  = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)
	exeNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$`)
	safeExeRe = regexp.MustCompile(`^/[A-Za-z0-9/._+-]+$`)
	// Kullanıcının değiştiremeyeceği ortam değişkenleri.
	reservedEnv = map[string]bool{"PORT": true, "HOST": true, "HOME": true, "PATH": true, "USER": true, "LOGNAME": true, "SHELL": true, "LD_PRELOAD": true, "LD_LIBRARY_PATH": true}
)

// UnitName, sitenin uygulama servisinin adıdır (".service" eki olmadan).
func UnitName(name string) string {
	s := strings.ReplaceAll(name, ".", "-")
	if len(s) > 48 {
		sum := sha256.Sum256([]byte(name))
		s = s[:40] + "-" + hex.EncodeToString(sum[:])[:7]
	}
	return "orion-app-" + s
}

// AppSpec, bir Node.js veya Python uygulamasının istenen durumudur.
type AppSpec struct {
	Name     string            `json:"name"`
	RootPath string            `json:"rootPath"`
	AppDir   string            `json:"appDir"`
	Runtime  string            `json:"runtime"`
	Command  []string          `json:"command"`
	Port     int               `json:"port"`
	Env      map[string]string `json:"env"`
	// Restart: yapılandırmadan sonra uygulama (yeniden) başlatılsın mı.
	Restart bool `json:"restart"`
}

func validateEnv(env map[string]string) error {
	if len(env) > 200 {
		return fmt.Errorf("en fazla 200 ortam değişkeni tanımlanabilir")
	}
	for k, v := range env {
		if !envKeyRe.MatchString(k) {
			return fmt.Errorf("geçersiz ortam değişkeni adı: %q", k)
		}
		if reservedEnv[k] || strings.HasPrefix(k, "SYSTEMD_") {
			return fmt.Errorf("%s panel tarafından yönetilir, değiştirilemez", k)
		}
		if len(v) > 8192 || strings.ContainsAny(v, "\x00\r\n") {
			return fmt.Errorf("%s değeri çok uzun veya satır sonu içeriyor", k)
		}
	}
	return nil
}

func validateArgs(args []string) error {
	if len(args) == 0 || len(args) > 64 {
		return fmt.Errorf("komut 1-64 parçadan oluşmalı")
	}
	for _, a := range args {
		if len(a) > 1024 {
			return fmt.Errorf("komut argümanı çok uzun")
		}
		for _, r := range a {
			if r < 0x20 || r == 0x7f {
				return fmt.Errorf("komut kontrol karakteri içeremez")
			}
		}
	}
	return nil
}

func (s *AppSpec) validate(m *Manager) error {
	if !ValidHostname(s.Name) {
		return fmt.Errorf("geçersiz alan adı: %q", s.Name)
	}
	if _, err := RootFor(m.Cfg.SiteRoots, s.Name, s.RootPath); err != nil {
		return err
	}
	if err := CleanUnder(s.RootPath, s.AppDir); err != nil || s.AppDir == s.RootPath {
		return fmt.Errorf("uygulama dizini site kökü altında bir klasör olmalı")
	}
	if rel, _ := filepath.Rel(s.RootPath, s.AppDir); strings.SplitN(rel, "/", 2)[0] == "logs" {
		return fmt.Errorf("uygulama dizini logs olamaz")
	}
	if s.Port < 1024 || s.Port > 65535 {
		return fmt.Errorf("port 1024-65535 arasında olmalı")
	}
	if err := validateArgs(s.Command); err != nil {
		return err
	}
	return validateEnv(s.Env)
}

// pathDirs, çalışma ortamına göre PATH dizinleri (öncelik sırasıyla).
func pathDirs(rt Runtime, rootPath, appDir string) []string {
	dirs := []string{}
	if rt.Kind == "python" {
		dirs = append(dirs, filepath.Join(rootPath, "venv", "bin"))
	}
	if rt.Kind == "node" {
		dirs = append(dirs, filepath.Join(appDir, "node_modules", ".bin"))
	}
	dirs = append(dirs, rt.BinDir, "/usr/local/bin", "/usr/bin", "/bin")
	seen := map[string]bool{}
	out := []string{}
	for _, d := range dirs {
		if !seen[d] {
			seen[d] = true
			out = append(out, d)
		}
	}
	return out
}

// resolveExe, komutun ilk parçasını izinli bir mutlak yola çevirir:
//   - "node", "npm", "gunicorn" gibi adlar: yalnızca çalışma ortamının bin dizini, uygulamanın
//     node_modules/.bin dizini veya sitenin venv/bin dizininde aranır.
//   - "./server" veya "bin/start" gibi yollar: uygulama dizini altında olmalıdır.
func resolveExe(rt Runtime, rootPath, appDir, exe string) (string, error) {
	if strings.Contains(exe, "/") {
		p := filepath.Clean(filepath.Join(appDir, exe))
		if filepath.IsAbs(exe) || CleanUnder(appDir, p) != nil {
			return "", fmt.Errorf("program uygulama dizini içinde olmalı: %q", exe)
		}
		real, err := filepath.EvalSymlinks(p)
		if err != nil || CleanUnder(rootPath, real) != nil {
			return "", fmt.Errorf("program bulunamadı veya site dizini dışında: %q", exe)
		}
		return p, nil
	}
	if !exeNameRe.MatchString(exe) {
		return "", fmt.Errorf("geçersiz program adı: %q", exe)
	}
	if rt.Kind == "python" && (exe == "python" || exe == "python3" || exe == "pip" || exe == "pip3") {
		p := filepath.Join(rootPath, "venv", "bin", exe)
		if _, err := os.Stat(p); err != nil {
			return "", fmt.Errorf("sanal ortam (venv) bulunamadı; önce dağıtım (deploy) çalıştırın")
		}
		return p, nil
	}
	type loc struct {
		dir   string
		names map[string]bool // nil: dizindeki her program
	}
	nodeTools := map[string]bool{"node": true, "npm": true, "npx": true, "corepack": true, "yarn": true, "pnpm": true}
	var locs []loc
	switch rt.Kind {
	case "python":
		locs = []loc{{dir: filepath.Join(rootPath, "venv", "bin")}}
	case "node":
		locs = []loc{{dir: filepath.Join(appDir, "node_modules", ".bin")}}
		if rt.Managed {
			locs = append(locs, loc{dir: rt.BinDir})
		} else {
			locs = append(locs, loc{dir: rt.BinDir, names: nodeTools})
		}
	}
	tried := []string{}
	for _, l := range locs {
		tried = append(tried, l.dir)
		if l.names != nil && !l.names[exe] {
			continue
		}
		p := filepath.Join(l.dir, exe)
		if st, err := os.Stat(p); err == nil && !st.IsDir() && st.Mode()&0o111 != 0 {
			return p, nil
		}
	}
	return "", fmt.Errorf("%q bulunamadı. İzin verilen konumlar: %s", exe, strings.Join(tried, ", "))
}

// systemdQuote, bir argümanı systemd ExecStart sözdizimi için güvenli biçimde tırnaklar.
func systemdQuote(a string) string {
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, `%`, `%%`, `$`, `$$`)
	return `"` + r.Replace(a) + `"`
}

func envQuote(v string) string {
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, `$`, `\$`, "`", "\\`")
	return `"` + r.Replace(v) + `"`
}

var unitTmpl = template.Must(template.New("unit").Parse(`# Orion Server Panel tarafından yönetilir. Elle yapılan değişiklikler üzerine yazılır.
# site: {{.Name}}
[Unit]
Description=Orion uygulaması {{.Name}}
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=120
StartLimitBurst=10

[Service]
Type=simple
User={{.User}}
Group={{.User}}
WorkingDirectory={{.AppDir}}
{{- range .Env}}
Environment={{.}}
{{- end}}
EnvironmentFile=-{{.EnvFile}}
ExecStart={{.ExecStart}}
Restart=on-failure
RestartSec=3
KillMode=mixed
TimeoutStopSec=20
SyslogIdentifier={{.Unit}}
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
`))

func (m *Manager) unitPath(unit string) string { return filepath.Join(m.Cfg.SystemdUnitDir, unit+".service") }
func (m *Manager) envPath(unit string) string  { return filepath.Join(m.Cfg.AppEnvDir, unit+".env") }

func requireSystemd() error {
	if !systemdAvailable() {
		return opErr("systemd bulunamadı; uygulama yönetimi yalnızca systemd kullanan sunucularda desteklenir")
	}
	return nil
}

// renderUnit, servis dosyasını üretir.
func (m *Manager) renderUnit(spec AppSpec, rt Runtime, id SiteIdentity) (string, error) {
	exe, err := resolveExe(rt, spec.RootPath, spec.AppDir, spec.Command[0])
	if err != nil {
		return "", opErr("%v", err)
	}
	port := strconv.Itoa(spec.Port)
	// Program yolu yalnızca güvenli karakterlerden oluşuyorsa tırnaksız yazılır (systemd'nin en uyumlu biçimi).
	first := systemdQuote(exe)
	if safeExeRe.MatchString(exe) {
		first = exe
	}
	parts := []string{first}
	for _, a := range spec.Command[1:] {
		a = strings.ReplaceAll(strings.ReplaceAll(a, "${PORT}", port), "$PORT", port)
		parts = append(parts, systemdQuote(a))
	}
	env := []string{
		systemdQuote("PORT=" + port),
		systemdQuote("HOST=127.0.0.1"),
		systemdQuote("HOME=" + HomeDir(spec.RootPath)),
		systemdQuote("PATH=" + strings.Join(pathDirs(rt, spec.RootPath, spec.AppDir), ":")),
	}
	if rt.Kind == "node" {
		env = append(env, systemdQuote("NODE_ENV=production"))
	} else {
		env = append(env, systemdQuote("PYTHONUNBUFFERED=1"), systemdQuote("VIRTUAL_ENV="+filepath.Join(spec.RootPath, "venv")))
	}
	unit := UnitName(spec.Name)
	var buf strings.Builder
	err = unitTmpl.Execute(&buf, map[string]any{
		"Name": spec.Name, "User": id.User, "AppDir": spec.AppDir, "Env": env, "EnvFile": m.envPath(unit),
		"ExecStart": strings.Join(parts, " "), "Unit": unit,
	})
	return buf.String(), err
}

func renderEnvFile(env map[string]string) string {
	keys := make([]string, 0, len(env))
	for k := range env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	b.WriteString("# Orion Server Panel tarafından yönetilir.\n")
	for _, k := range keys {
		b.WriteString(k + "=" + envQuote(env[k]) + "\n")
	}
	return b.String()
}

// AppResult, app.apply sonucudur.
type AppResult struct {
	Unit    string `json:"unit"`
	Changed bool   `json:"changed"`
}

// ApplyApp, uygulamanın systemd servisini ve ortam dosyasını yazar, etkinleştirir ve gerekirse (yeniden) başlatır.
func (m *Manager) ApplyApp(ctx context.Context, spec AppSpec) (AppResult, error) {
	if err := spec.validate(m); err != nil {
		return AppResult{}, opErr("%v", err)
	}
	if err := requireSystemd(); err != nil {
		return AppResult{}, err
	}
	rt, err := m.runtimeByID(ctx, spec.Runtime)
	if err != nil {
		return AppResult{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	id, err := m.Identity(ctx, spec.Name, spec.RootPath)
	if err != nil {
		return AppResult{}, err
	}
	if err := m.siteLayout(spec.RootPath, id); err != nil {
		return AppResult{}, err
	}
	if err := mkdirAllAs(spec.RootPath, spec.AppDir, id); err != nil {
		return AppResult{}, err
	}
	unit := UnitName(spec.Name)
	content, err := m.renderUnit(spec, rt, id)
	if err != nil {
		return AppResult{}, err
	}
	unitFile := m.unitPath(unit)
	old, readErr := os.ReadFile(unitFile)
	if readErr == nil && !strings.HasPrefix(string(old), "# Orion Server Panel") {
		return AppResult{}, opErr("%s Orion tarafından oluşturulmamış; üzerine yazılmayacak", unitFile)
	}
	if !m.unitActive(ctx, unit) && !portFree(spec.Port) {
		return AppResult{}, opErr("%d portu başka bir süreç tarafından kullanılıyor", spec.Port)
	}
	if err := os.MkdirAll(m.Cfg.AppEnvDir, 0o700); err != nil {
		return AppResult{}, opErr("%v", err)
	}
	envData := renderEnvFile(spec.Env)
	oldEnv, _ := os.ReadFile(m.envPath(unit))
	if err := writeAtomic(m.envPath(unit), []byte(envData), 0o600); err != nil {
		return AppResult{}, opErr("ortam dosyası yazılamadı: %v", err)
	}
	if err := writeAtomic(unitFile, []byte(content), 0o644); err != nil {
		return AppResult{}, opErr("servis dosyası yazılamadı: %v", err)
	}
	changed := string(old) != content || string(oldEnv) != envData
	if err := m.systemctl(ctx, "daemon-reload"); err != nil {
		return AppResult{}, err
	}
	if err := m.systemctl(ctx, "enable", unit+".service"); err != nil {
		return AppResult{}, err
	}
	if spec.Restart {
		if err := m.systemctl(ctx, "restart", unit+".service"); err != nil {
			return AppResult{}, err
		}
	}
	return AppResult{Unit: unit, Changed: changed}, nil
}

func (m *Manager) systemctl(ctx context.Context, args ...string) error {
	res, err := m.Run(ctx, 60*time.Second, "systemctl", args...)
	if err != nil {
		return opErr("systemctl %s çalıştırılamadı: %v", strings.Join(args, " "), err)
	}
	if res.ExitCode != 0 {
		return opErr("systemctl %s başarısız: %s", strings.Join(args, " "), strings.TrimSpace(res.Stderr))
	}
	return nil
}

func (m *Manager) unitActive(ctx context.Context, unit string) bool {
	res, err := m.Run(ctx, 10*time.Second, "systemctl", "is-active", unit+".service")
	return err == nil && strings.TrimSpace(res.Stdout) == "active"
}

func portFree(port int) bool {
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return false
	}
	_ = ln.Close()
	return true
}

// AppAction, uygulamayı başlatır, durdurur veya yeniden başlatır.
func (m *Manager) AppAction(ctx context.Context, name, action string) error {
	if !ValidHostname(name) {
		return opErr("geçersiz alan adı: %q", name)
	}
	switch action {
	case "start", "stop", "restart":
	default:
		return opErr("geçersiz işlem: %q", action)
	}
	if err := requireSystemd(); err != nil {
		return err
	}
	unit := UnitName(name)
	if _, err := os.Stat(m.unitPath(unit)); err != nil {
		return opErr("uygulama servisi bulunamadı; önce uygulamayı yapılandırın")
	}
	return m.systemctl(ctx, action, unit+".service")
}

// AppStatus, uygulama servisinin anlık durumudur.
type AppStatus struct {
	Unit        string `json:"unit"`
	Exists      bool   `json:"exists"`
	ActiveState string `json:"activeState"`
	SubState    string `json:"subState"`
	MainPID     int    `json:"mainPid"`
	Since       string `json:"since,omitempty"`
	MemoryBytes uint64 `json:"memoryBytes"`
	Restarts    int    `json:"restarts"`
	Enabled     bool   `json:"enabled"`
}

// AppStatusOf, systemctl show ile durumu okur.
func (m *Manager) AppStatusOf(ctx context.Context, name string) (AppStatus, error) {
	if !ValidHostname(name) {
		return AppStatus{}, opErr("geçersiz alan adı: %q", name)
	}
	unit := UnitName(name)
	st := AppStatus{Unit: unit}
	if _, err := os.Stat(m.unitPath(unit)); err != nil {
		return st, nil
	}
	st.Exists = true
	if err := requireSystemd(); err != nil {
		return st, err
	}
	res, err := m.Run(ctx, 10*time.Second, "systemctl", "show", unit+".service",
		"--property=ActiveState,SubState,MainPID,ActiveEnterTimestamp,MemoryCurrent,NRestarts,UnitFileState")
	if err != nil {
		return st, opErr("durum okunamadı: %v", err)
	}
	for _, line := range strings.Split(res.Stdout, "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok {
			continue
		}
		switch k {
		case "ActiveState":
			st.ActiveState = v
		case "SubState":
			st.SubState = v
		case "MainPID":
			st.MainPID, _ = strconv.Atoi(v)
		case "ActiveEnterTimestamp":
			if v != "" && v != "n/a" {
				st.Since = v
			}
		case "MemoryCurrent":
			st.MemoryBytes, _ = strconv.ParseUint(v, 10, 64)
		case "NRestarts":
			st.Restarts, _ = strconv.Atoi(v)
		case "UnitFileState":
			st.Enabled = v == "enabled"
		}
	}
	return st, nil
}

// AppLogs, uygulamanın son günlük satırlarını döndürür (journalctl, yalnızca bu servis).
func (m *Manager) AppLogs(ctx context.Context, name string, lines int) (string, error) {
	if !ValidHostname(name) {
		return "", opErr("geçersiz alan adı: %q", name)
	}
	if lines <= 0 || lines > 5000 {
		lines = 300
	}
	if err := requireSystemd(); err != nil {
		return "", err
	}
	res, err := m.Run(ctx, 20*time.Second, "journalctl", "--unit", UnitName(name)+".service", "--lines", strconv.Itoa(lines), "--no-pager", "--output", "short-iso")
	if err != nil {
		return "", opErr("günlük okunamadı: %v", err)
	}
	return res.Stdout, nil
}

// RemoveApp, uygulamayı durdurur ve servis/ortam dosyalarını kaldırır.
func (m *Manager) RemoveApp(ctx context.Context, name string) error {
	if !ValidHostname(name) {
		return opErr("geçersiz alan adı: %q", name)
	}
	unit := UnitName(name)
	unitFile := m.unitPath(unit)
	old, err := os.ReadFile(unitFile)
	if err != nil {
		_ = os.Remove(m.envPath(unit))
		return nil
	}
	if !strings.HasPrefix(string(old), "# Orion Server Panel") {
		return opErr("%s Orion tarafından oluşturulmamış; silinmeyecek", unitFile)
	}
	if systemdAvailable() {
		_ = m.systemctl(ctx, "disable", "--now", unit+".service")
	}
	_ = os.Remove(unitFile)
	_ = os.Remove(m.envPath(unit))
	if systemdAvailable() {
		_ = m.systemctl(ctx, "daemon-reload")
	}
	return nil
}

