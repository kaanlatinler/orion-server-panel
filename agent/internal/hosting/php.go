package hosting

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"text/template"
	"time"
)

var phpVersionRe = regexp.MustCompile(`^[5-9]\.[0-9]$`)

// PHPVersion, kurulu bir PHP-FPM sürümüdür.
type PHPVersion struct {
	Version string `json:"version"`
	Service string `json:"service"`
	Running bool   `json:"running"`
}

// PHPVersions, sunucuda kurulu PHP-FPM sürümlerini döndürür (/etc/php/X.Y/fpm + /usr/sbin/php-fpmX.Y).
func (m *Manager) PHPVersions(ctx context.Context) ([]PHPVersion, error) {
	entries, err := os.ReadDir(m.Cfg.PHPDir)
	if err != nil {
		if os.IsNotExist(err) {
			return []PHPVersion{}, nil
		}
		return nil, opErr("%s okunamadı: %v", m.Cfg.PHPDir, err)
	}
	out := []PHPVersion{}
	for _, e := range entries {
		v := e.Name()
		if !phpVersionRe.MatchString(v) {
			continue
		}
		if st, err := os.Stat(filepath.Join(m.Cfg.PHPDir, v, "fpm", "pool.d")); err != nil || !st.IsDir() {
			continue
		}
		if _, err := m.Resolve("php-fpm" + v); err != nil {
			continue
		}
		out = append(out, PHPVersion{Version: v, Service: "php" + v + "-fpm", Running: m.fpmRunning(ctx, v)})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Version > out[j].Version })
	return out, nil
}

func (m *Manager) fpmRunning(ctx context.Context, v string) bool {
	if systemdAvailable() {
		res, err := m.Run(ctx, 10*time.Second, "systemctl", "is-active", "php"+v+"-fpm")
		return err == nil && strings.TrimSpace(res.Stdout) == "active"
	}
	_, err := os.Stat(filepath.Join(m.Cfg.PHPRunDir, "php"+v+"-fpm.pid"))
	return err == nil
}

// PHPSettings, havuz başına izin verilen PHP ayarlarıdır (her biri doğrulanır).
type PHPSettings struct {
	MemoryLimitMB     int  `json:"memoryLimitMb"`
	UploadMaxMB       int  `json:"uploadMaxMb"`
	MaxExecutionTime  int  `json:"maxExecutionTime"`
	MaxChildren       int  `json:"maxChildren"`
	DisplayErrors     bool `json:"displayErrors"`
}

func (s *PHPSettings) normalize() error {
	if s.MemoryLimitMB == 0 {
		s.MemoryLimitMB = 256
	}
	if s.UploadMaxMB == 0 {
		s.UploadMaxMB = 64
	}
	if s.MaxExecutionTime == 0 {
		s.MaxExecutionTime = 60
	}
	if s.MaxChildren == 0 {
		s.MaxChildren = 5
	}
	switch {
	case s.MemoryLimitMB < 32 || s.MemoryLimitMB > 8192:
		return fmt.Errorf("memory_limit 32-8192 MB arasında olmalı")
	case s.UploadMaxMB < 1 || s.UploadMaxMB > 4096:
		return fmt.Errorf("upload_max_filesize 1-4096 MB arasında olmalı")
	case s.MaxExecutionTime < 5 || s.MaxExecutionTime > 3600:
		return fmt.Errorf("max_execution_time 5-3600 saniye arasında olmalı")
	case s.MaxChildren < 1 || s.MaxChildren > 100:
		return fmt.Errorf("pm.max_children 1-100 arasında olmalı")
	}
	return nil
}

// PoolParams, php.pool.apply parametreleridir.
type PoolParams struct {
	Name     string      `json:"name"`
	RootPath string      `json:"rootPath"`
	Version  string      `json:"version"`
	Settings PHPSettings `json:"settings"`
	// Env: PHP'ye env[] ile verilecek ortam değişkenleri (ör. Laravel APP_KEY, DB_PASSWORD).
	Env map[string]string `json:"env"`
}

// poolMarker, PHP-FPM ini sözdizimine uygun işaretçi (# yorumları desteklenmez).
var poolMarker = ";" + Marker[1:]

var poolTmpl = template.Must(template.New("pool").Parse(poolMarker + `
; site: {{.Name}}
[orion-{{.Name}}]
user = {{.User}}
group = {{.User}}
listen = {{.Socket}}
listen.owner = {{.WebUser}}
listen.group = {{.WebUser}}
listen.mode = 0660

pm = ondemand
pm.max_children = {{.S.MaxChildren}}
pm.process_idle_timeout = 10s
pm.max_requests = 500

chdir = /
catch_workers_output = yes
security.limit_extensions = .php

php_admin_value[open_basedir] = {{.Root}}/:/usr/share/php/:/usr/share/pear/
php_admin_value[upload_tmp_dir] = {{.Tmp}}
php_admin_value[session.save_path] = {{.Tmp}}
php_admin_value[sys_temp_dir] = {{.Tmp}}
php_admin_value[error_log] = {{.Root}}/logs/php-error.log
php_admin_flag[log_errors] = on
php_admin_value[disable_functions] = exec,passthru,shell_exec,system,proc_open,popen,pcntl_exec
php_value[memory_limit] = {{.S.MemoryLimitMB}}M
php_value[upload_max_filesize] = {{.S.UploadMaxMB}}M
php_value[post_max_size] = {{.S.UploadMaxMB}}M
php_value[max_execution_time] = {{.S.MaxExecutionTime}}
php_flag[display_errors] = {{if .S.DisplayErrors}}on{{else}}off{{end}}
{{- range $k, $v := .Env}}
env[{{$k}}] = "{{$v}}"
{{- end}}
`))

func (m *Manager) phpSocket(name string) string {
	return filepath.Join(m.Cfg.PHPRunDir, "orion-"+name+".sock")
}

func (m *Manager) poolFile(version, name string) string {
	return filepath.Join(m.Cfg.PHPDir, version, "fpm", "pool.d", "orion-"+name+".conf")
}

// poolVersion, sitenin havuzunun hangi PHP sürümünde olduğunu döndürür.
func (m *Manager) poolVersion(name string) (string, bool) {
	entries, _ := os.ReadDir(m.Cfg.PHPDir)
	for _, e := range entries {
		if phpVersionRe.MatchString(e.Name()) {
			if _, err := os.Stat(m.poolFile(e.Name(), name)); err == nil {
				return e.Name(), true
			}
		}
	}
	return "", false
}

// ApplyPool, siteye özel PHP-FPM havuzunu yazar, test eder ve PHP-FPM'i yeniden yükler.
// Site başka bir sürümdeyse eski havuz kaldırılır.
func (m *Manager) ApplyPool(ctx context.Context, p PoolParams) error {
	if !ValidHostname(p.Name) {
		return opErr("geçersiz alan adı: %q", p.Name)
	}
	if _, err := RootFor(m.Cfg.SiteRoots, p.Name, p.RootPath); err != nil {
		return opErr("%v", err)
	}
	if !phpVersionRe.MatchString(p.Version) {
		return opErr("geçersiz PHP sürümü: %q", p.Version)
	}
	if err := p.Settings.normalize(); err != nil {
		return opErr("%v", err)
	}
	if err := validateEnv(p.Env); err != nil {
		return opErr("%v", err)
	}
	for k, v := range p.Env {
		if strings.ContainsAny(v, `"\$;`) {
			return opErr("%s: PHP ortam değişkeni değerleri \" \\ $ ; karakterlerini içeremez", k)
		}
	}
	if _, err := m.Resolve("php-fpm" + p.Version); err != nil {
		return opErr("PHP %s kurulu değil. Kurmak için: sudo apt install php%s-fpm", p.Version, p.Version)
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	id, err := m.Identity(ctx, p.Name, p.RootPath)
	if err != nil {
		return err
	}
	if err := m.siteLayout(p.RootPath, id); err != nil {
		return err
	}
	var buf strings.Builder
	if err := poolTmpl.Execute(&buf, map[string]any{
		"Name": p.Name, "User": id.User, "Socket": m.phpSocket(p.Name), "WebUser": m.Cfg.SiteUser,
		"Root": p.RootPath, "Tmp": TmpDir(p.RootPath), "S": p.Settings, "Env": p.Env,
	}); err != nil {
		return opErr("havuz yapılandırması üretilemedi: %v", err)
	}
	// php-error.log: site kullanıcısına ait, root'a ait logs dizininde (kullanıcı dosyayı değiştiremez).
	errLog := filepath.Join(p.RootPath, "logs", "php-error.log")
	if f, err := os.OpenFile(errLog, os.O_CREATE|os.O_WRONLY|os.O_APPEND|syscallNoFollow, 0o640); err == nil {
		_ = f.Close()
		_ = os.Lchown(errLog, id.UID, id.GID)
	}

	target := m.poolFile(p.Version, p.Name)
	old, readErr := os.ReadFile(target)
	if readErr == nil && !strings.HasPrefix(string(old), poolMarker) {
		return opErr("%s Orion tarafından oluşturulmamış; üzerine yazılmayacak", target)
	}
	prevVersion, hadPrev := m.poolVersion(p.Name)
	// 0600: havuz dosyası parola gibi gizli ortam değişkenleri içerebilir (PHP-FPM ana süreci root olarak okur).
	if err := writeAtomic(target, []byte(buf.String()), 0o600); err != nil {
		return opErr("havuz dosyası yazılamadı: %v", err)
	}
	restore := func() {
		if readErr == nil {
			_ = writeAtomic(target, old, 0o600)
		} else {
			_ = os.Remove(target)
		}
	}
	if err := m.fpmTestReload(ctx, p.Version); err != nil {
		restore()
		_ = m.fpmTestReload(ctx, p.Version)
		return err
	}
	if hadPrev && prevVersion != p.Version {
		_ = os.Remove(m.poolFile(prevVersion, p.Name))
		_ = m.fpmTestReload(ctx, prevVersion)
	}
	return nil
}

// RemovePool, sitenin havuzunu (hangi sürümde olursa olsun) kaldırır.
func (m *Manager) RemovePool(ctx context.Context, name string) error {
	if !ValidHostname(name) {
		return opErr("geçersiz alan adı: %q", name)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	v, ok := m.poolVersion(name)
	if !ok {
		return nil
	}
	f := m.poolFile(v, name)
	if old, err := os.ReadFile(f); err == nil && !strings.HasPrefix(string(old), poolMarker) {
		return opErr("%s Orion tarafından oluşturulmamış; silinmeyecek", f)
	}
	_ = os.Remove(f)
	return m.fpmTestReload(ctx, v)
}

func (m *Manager) fpmTestReload(ctx context.Context, v string) error {
	res, err := m.Run(ctx, 30*time.Second, "php-fpm"+v, "-t")
	if err != nil {
		return opErr("php-fpm%s -t çalıştırılamadı: %v", v, err)
	}
	if res.ExitCode != 0 {
		return opErr("PHP-FPM yapılandırma testi başarısız, değişiklik geri alındı:\n%s", strings.TrimSpace(res.Stderr+res.Stdout))
	}
	service := "php" + v + "-fpm"
	if systemdAvailable() {
		action := "reload"
		if !m.fpmRunning(ctx, v) {
			action = "restart"
		}
		res, err = m.Run(ctx, 60*time.Second, "systemctl", action, service)
	} else {
		// systemd olmayan ortam (geliştirme/konteyner): ana süreci başlat veya USR2 ile yeniden yükle.
		pidFile := filepath.Join(m.Cfg.PHPRunDir, "php"+v+"-fpm.pid")
		if pid, ok := readPid(pidFile); ok {
			return signalReload(pid)
		}
		_ = os.MkdirAll(m.Cfg.PHPRunDir, 0o755)
		res, err = m.Run(ctx, 30*time.Second, "php-fpm"+v, "--daemonize", "--pid", pidFile)
	}
	if err != nil {
		return opErr("%s yeniden yüklenemedi: %v", service, err)
	}
	if res.ExitCode != 0 {
		return opErr("%s yeniden yüklenemedi:\n%s", service, strings.TrimSpace(res.Stderr))
	}
	// Socket'in oluşmasını kısa süre bekle.
	return nil
}
