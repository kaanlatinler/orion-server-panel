package ops

import (
	"context"
	"net"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/mem"
	"github.com/shirou/gopsutil/v4/process"

	"orion/agent/internal/config"
	"orion/agent/internal/execx"
	"orion/agent/internal/metrics"
)

// Version, derleme sırasında -ldflags ile ayarlanır.
var Version = "0.1.0-dev"

// Deps, işlemlerin ihtiyaç duyduğu paylaşılan bağımlılıklardır.
type Deps struct {
	Config  *config.Config
	Sampler *metrics.Sampler
}

// SystemInfo, sunucunun statik bilgileridir.
type SystemInfo struct {
	Hostname        string   `json:"hostname"`
	OS              string   `json:"os"`
	Platform        string   `json:"platform"`
	PlatformVersion string   `json:"platformVersion"`
	KernelVersion   string   `json:"kernelVersion"`
	Arch            string   `json:"arch"`
	CPUModel        string   `json:"cpuModel"`
	CPUCores        int      `json:"cpuCores"`
	CPUThreads      int      `json:"cpuThreads"`
	MemoryTotal     uint64   `json:"memoryTotal"`
	SwapTotal       uint64   `json:"swapTotal"`
	DiskTotal       uint64   `json:"diskTotal"`
	BootTime        uint64   `json:"bootTime"`
	UptimeSeconds   uint64   `json:"uptimeSeconds"`
	ServerTime      string   `json:"serverTime"`
	Timezone        string   `json:"timezone"`
	IPv4            []string `json:"ipv4"`
	IPv6            []string `json:"ipv6"`
	Virtualization  string   `json:"virtualization"`
}

// DiskUsage, bir bağlama noktasının kullanımıdır.
type DiskUsage struct {
	Mountpoint  string  `json:"mountpoint"`
	Device      string  `json:"device"`
	Fstype      string  `json:"fstype"`
	Total       uint64  `json:"total"`
	Used        uint64  `json:"used"`
	Free        uint64  `json:"free"`
	UsedPercent float64 `json:"usedPercent"`
}

// ProcessInfo, çalışan bir süreçtir.
type ProcessInfo struct {
	PID        int32   `json:"pid"`
	Name       string  `json:"name"`
	User       string  `json:"user"`
	CPUPercent float64 `json:"cpuPercent"`
	MemPercent float32 `json:"memPercent"`
	RSS        uint64  `json:"rss"`
	Status     string  `json:"status"`
	Command    string  `json:"command"`
	StartedAt  int64   `json:"startedAt"`
}

type ProcessesParams struct {
	SortBy string `json:"sortBy"`
	Limit  int    `json:"limit"`
}

func (p *ProcessesParams) Validate() error {
	if p.SortBy == "" {
		p.SortBy = "cpu"
	}
	if p.SortBy != "cpu" && p.SortBy != "memory" {
		return InvalidParams("sortBy yalnızca cpu veya memory olabilir")
	}
	if p.Limit == 0 {
		p.Limit = 50
	}
	if p.Limit < 1 || p.Limit > 500 {
		return InvalidParams("limit 1-500 arasında olmalı")
	}
	return nil
}

type HistoryParams struct {
	SinceTS int64 `json:"sinceTs"`
}

type RebootParams struct {
	DelaySeconds int `json:"delaySeconds"`
}

func (p *RebootParams) Validate() error {
	if p.DelaySeconds < 0 || p.DelaySeconds > 300 {
		return InvalidParams("delaySeconds 0-300 arasında olmalı")
	}
	return nil
}

var rebootOnce sync.Once

// ignoredFS, kullanıcı için anlamsız (salt okunur imaj veya bellek tabanlı) dosya sistemleri.
var ignoredFS = map[string]bool{"squashfs": true, "tmpfs": true, "devtmpfs": true, "overlay": true, "iso9660": true}

// RegisterSystem, sistem işlemlerini kaydeder.
func RegisterSystem(r *Registry, d *Deps) {
	Register(r, "ping", func(ctx context.Context, _ Empty) (map[string]any, error) {
		return map[string]any{"version": Version, "platform": runtime.GOOS, "capabilities": r.Names()}, nil
	})

	Register(r, "system.info", func(ctx context.Context, _ Empty) (SystemInfo, error) {
		return systemInfo(ctx, d)
	})

	Register(r, "system.metrics", func(ctx context.Context, _ Empty) (metrics.Sample, error) {
		s, ok := d.Sampler.History.Latest()
		if !ok {
			return s, &Error{Code: "NOT_READY", Message: "metrikler henüz hazır değil, birkaç saniye sonra tekrar deneyin"}
		}
		return s, nil
	})

	Register(r, "system.metrics.history", func(ctx context.Context, p HistoryParams) (map[string]any, error) {
		return map[string]any{
			"intervalSeconds": d.Sampler.Interval.Seconds(),
			"samples":         d.Sampler.History.Since(p.SinceTS),
		}, nil
	})

	Register(r, "system.disks", func(ctx context.Context, _ Empty) ([]DiskUsage, error) {
		parts, err := disk.PartitionsWithContext(ctx, false)
		if err != nil {
			return nil, Failed("disk bölümleri okunamadı: %v", err)
		}
		out := []DiskUsage{}
		seen := map[string]bool{}
		for _, p := range parts {
			if seen[p.Device] || ignoredFS[p.Fstype] || strings.HasPrefix(p.Mountpoint, "/snap") || strings.HasPrefix(p.Mountpoint, "/boot/efi") {
				continue
			}
			u, err := disk.UsageWithContext(ctx, p.Mountpoint)
			if err != nil || u.Total == 0 {
				continue
			}
			seen[p.Device] = true
			out = append(out, DiskUsage{p.Mountpoint, p.Device, p.Fstype, u.Total, u.Used, u.Free, round(u.UsedPercent)})
		}
		return out, nil
	})

	Register(r, "system.processes", func(ctx context.Context, p ProcessesParams) (map[string]any, error) {
		procs, err := process.ProcessesWithContext(ctx)
		if err != nil {
			return nil, Failed("süreç listesi alınamadı: %v", err)
		}
		items := make([]ProcessInfo, 0, len(procs))
		for _, pr := range procs {
			name, err := pr.NameWithContext(ctx)
			if err != nil {
				continue
			}
			info := ProcessInfo{PID: pr.Pid, Name: name}
			info.User, _ = pr.UsernameWithContext(ctx)
			if c, err := pr.CPUPercentWithContext(ctx); err == nil {
				info.CPUPercent = round(c)
			}
			info.MemPercent, _ = pr.MemoryPercentWithContext(ctx)
			if mi, err := pr.MemoryInfoWithContext(ctx); err == nil {
				info.RSS = mi.RSS
			}
			if st, err := pr.StatusWithContext(ctx); err == nil && len(st) > 0 {
				info.Status = st[0]
			}
			if cmd, err := pr.CmdlineWithContext(ctx); err == nil {
				info.Command = truncate(cmd, 512)
			}
			info.StartedAt, _ = pr.CreateTimeWithContext(ctx)
			items = append(items, info)
		}
		sort.Slice(items, func(i, j int) bool {
			if p.SortBy == "memory" {
				return items[i].RSS > items[j].RSS
			}
			return items[i].CPUPercent > items[j].CPUPercent
		})
		total := len(items)
		if len(items) > p.Limit {
			items = items[:p.Limit]
		}
		return map[string]any{"total": total, "items": items}, nil
	})

	Register(r, "system.reboot", func(ctx context.Context, p RebootParams) (map[string]any, error) {
		if !d.Config.AllowReboot {
			return nil, Unsupported("yeniden başlatma yapılandırmada devre dışı")
		}
		if d.Config.Dev || runtime.GOOS != "linux" {
			return nil, Unsupported("yeniden başlatma geliştirme modunda devre dışıdır")
		}
		if _, err := execx.Resolve("systemctl"); err != nil {
			return nil, Failed("%v", err)
		}
		at := time.Now().Add(time.Duration(p.DelaySeconds) * time.Second)
		scheduled := false
		rebootOnce.Do(func() {
			scheduled = true
			time.AfterFunc(time.Until(at), func() {
				_, _ = execx.Run(context.Background(), 30*time.Second, "systemctl", "reboot")
			})
		})
		if !scheduled {
			return nil, Failed("yeniden başlatma zaten planlandı")
		}
		return map[string]any{"scheduledAt": at.UTC().Format(time.RFC3339)}, nil
	})
}

func systemInfo(ctx context.Context, d *Deps) (SystemInfo, error) {
	hi, err := host.InfoWithContext(ctx)
	if err != nil {
		return SystemInfo{}, Failed("sistem bilgisi alınamadı: %v", err)
	}
	info := SystemInfo{
		Hostname:        hi.Hostname,
		OS:              hi.OS,
		Platform:        hi.Platform,
		PlatformVersion: hi.PlatformVersion,
		KernelVersion:   hi.KernelVersion,
		Arch:            hi.KernelArch,
		BootTime:        hi.BootTime,
		UptimeSeconds:   hi.Uptime,
		ServerTime:      time.Now().Format(time.RFC3339),
		Virtualization:  hi.VirtualizationSystem,
		IPv4:            []string{},
		IPv6:            []string{},
	}
	info.Timezone, _ = time.Now().Zone()
	if ci, err := cpu.InfoWithContext(ctx); err == nil && len(ci) > 0 {
		info.CPUModel = strings.TrimSpace(ci[0].ModelName)
	}
	info.CPUCores, _ = cpu.CountsWithContext(ctx, false)
	info.CPUThreads, _ = cpu.CountsWithContext(ctx, true)
	if vm, err := mem.VirtualMemoryWithContext(ctx); err == nil {
		info.MemoryTotal = vm.Total
	}
	if sw, err := mem.SwapMemoryWithContext(ctx); err == nil {
		info.SwapTotal = sw.Total
	}
	if du, err := disk.UsageWithContext(ctx, d.Config.DiskPath); err == nil {
		info.DiskTotal = du.Total
	}
	info.IPv4, info.IPv6 = publicAddrs()
	return info, nil
}

// publicAddrs, loopback ve link-local dışındaki arayüz adreslerini döndürür.
func publicAddrs() (v4, v6 []string) {
	v4, v6 = []string{}, []string{}
	ifaces, err := net.Interfaces()
	if err != nil {
		return
	}
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 || strings.HasPrefix(ifc.Name, "docker") || strings.HasPrefix(ifc.Name, "veth") || strings.HasPrefix(ifc.Name, "br-") {
			continue
		}
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			ipn, ok := a.(*net.IPNet)
			if !ok || ipn.IP.IsLinkLocalUnicast() || ipn.IP.IsLoopback() {
				continue
			}
			if ipn.IP.To4() != nil {
				v4 = append(v4, ipn.IP.String())
			} else {
				v6 = append(v6, ipn.IP.String())
			}
		}
	}
	return
}

func round(v float64) float64 { return float64(int64(v*100+0.5)) / 100 }

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}
