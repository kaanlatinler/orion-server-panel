package ops

import (
	"bufio"
	"context"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"orion/agent/internal/execx"
)

// ServiceStatus, bir systemd servisinin durumudur.
type ServiceStatus struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	LoadState   string `json:"loadState"`
	ActiveState string `json:"activeState"`
	SubState    string `json:"subState"`
	Enabled     string `json:"enabled"`
	MainPID     int    `json:"mainPid"`
	MemoryBytes uint64 `json:"memoryBytes"`
	Since       string `json:"since"`
	Installed   bool   `json:"installed"`
	// Critical: panelden durdurulamaz (yalnızca yeniden başlatılabilir).
	Critical bool `json:"critical"`
}

var showProps = "Id,Description,LoadState,ActiveState,SubState,UnitFileState,MainPID,MemoryCurrent,ActiveEnterTimestamp"

// RegisterServices, servis işlemlerini kaydeder (Faz 1: yalnızca okuma).
func RegisterServices(r *Registry, d *Deps) {
	Register(r, "service.list", func(ctx context.Context, _ Empty) ([]ServiceStatus, error) {
		if runtime.GOOS != "linux" {
			return nil, Unsupported("servis yönetimi yalnızca Linux (systemd) üzerinde desteklenir")
		}
		names, err := discoverServices(ctx, d)
		if err != nil {
			return nil, err
		}
		list, err := showServices(ctx, names)
		for i := range list {
			list[i].Critical = d.Config.ServiceCritical(list[i].Name)
		}
		return list, err
	})
}

// discoverServices, allowlist'teki sabit servisler + desenlere uyan kurulu servisleri döndürür.
func discoverServices(ctx context.Context, d *Deps) ([]string, error) {
	set := map[string]bool{}
	for _, s := range d.Config.Services {
		set[s] = true
	}
	res, err := execx.Run(ctx, 10*time.Second, "systemctl", "list-units", "--type=service", "--all", "--plain", "--no-legend", "--no-pager")
	if err != nil {
		return nil, Failed("systemctl çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		return nil, Failed("systemd servis listesi alınamadı: %s", strings.TrimSpace(res.Stderr))
	}
	sc := bufio.NewScanner(strings.NewReader(res.Stdout))
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) == 0 {
			continue
		}
		name := strings.TrimSuffix(fields[0], ".service")
		if d.Config.ServiceAllowed(name) {
			set[name] = true
		}
	}
	names := make([]string, 0, len(set))
	for n := range set {
		names = append(names, n)
	}
	sort.Strings(names)
	return names, nil
}

func showServices(ctx context.Context, names []string) ([]ServiceStatus, error) {
	if len(names) == 0 {
		return []ServiceStatus{}, nil
	}
	args := []string{"show", "--no-pager", "--property=" + showProps}
	for _, n := range names {
		args = append(args, n+".service")
	}
	res, err := execx.Run(ctx, 10*time.Second, "systemctl", args...)
	if err != nil {
		return nil, Failed("systemctl show başarısız: %v", err)
	}
	if res.ExitCode != 0 && strings.TrimSpace(res.Stdout) == "" {
		return nil, Failed("servis durumu alınamadı: %s", strings.TrimSpace(res.Stderr))
	}
	return ParseShowOutput(res.Stdout), nil
}

// ParseShowOutput, "systemctl show" çıktısını (boş satırla ayrılmış bloklar) ayrıştırır.
func ParseShowOutput(out string) []ServiceStatus {
	var list []ServiceStatus
	cur := map[string]string{}
	flush := func() {
		if len(cur) == 0 {
			return
		}
		s := ServiceStatus{
			Name:        strings.TrimSuffix(cur["Id"], ".service"),
			Description: cur["Description"],
			LoadState:   cur["LoadState"],
			ActiveState: cur["ActiveState"],
			SubState:    cur["SubState"],
			Enabled:     cur["UnitFileState"],
			Since:       cur["ActiveEnterTimestamp"],
		}
		s.Installed = s.LoadState != "not-found" && s.LoadState != ""
		s.MainPID, _ = strconv.Atoi(cur["MainPID"])
		if m, err := strconv.ParseUint(cur["MemoryCurrent"], 10, 64); err == nil && m < 1<<62 {
			s.MemoryBytes = m
		}
		list = append(list, s)
		cur = map[string]string{}
	}
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		line := sc.Text()
		if strings.TrimSpace(line) == "" {
			flush()
			continue
		}
		if k, v, ok := strings.Cut(line, "="); ok {
			cur[k] = v
		}
	}
	flush()
	if list == nil {
		list = []ServiceStatus{}
	}
	return list
}
