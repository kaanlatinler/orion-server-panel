// Package metrics, sistem metriklerini düzenli aralıklarla örnekler ve kısa geçmişi bellekte tutar.
package metrics

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/shirou/gopsutil/v4/mem"
	"github.com/shirou/gopsutil/v4/net"
)

// Sample, tek bir ölçüm anıdır. Alan adları API tarafındaki MetricsSample ile aynıdır.
type Sample struct {
	TS                   int64     `json:"ts"`
	CPUPercent           float64   `json:"cpuPercent"`
	PerCPU               []float64 `json:"perCpu"`
	Load1                float64   `json:"load1"`
	Load5                float64   `json:"load5"`
	Load15               float64   `json:"load15"`
	MemTotal             uint64    `json:"memTotal"`
	MemUsed              uint64    `json:"memUsed"`
	MemAvailable         uint64    `json:"memAvailable"`
	MemPercent           float64   `json:"memPercent"`
	SwapTotal            uint64    `json:"swapTotal"`
	SwapUsed             uint64    `json:"swapUsed"`
	DiskTotal            uint64    `json:"diskTotal"`
	DiskUsed             uint64    `json:"diskUsed"`
	DiskPercent          float64   `json:"diskPercent"`
	NetRxBytesPerSec     float64   `json:"netRxBytesPerSec"`
	NetTxBytesPerSec     float64   `json:"netTxBytesPerSec"`
	NetRxTotal           uint64    `json:"netRxTotal"`
	NetTxTotal           uint64    `json:"netTxTotal"`
	DiskReadBytesPerSec  float64   `json:"diskReadBytesPerSec"`
	DiskWriteBytesPerSec float64   `json:"diskWriteBytesPerSec"`
}

// Ring, sabit kapasiteli dairesel tampon.
type Ring struct {
	mu    sync.RWMutex
	items []Sample
	next  int
	full  bool
}

func NewRing(capacity int) *Ring { return &Ring{items: make([]Sample, capacity)} }

func (r *Ring) Push(s Sample) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.items[r.next] = s
	r.next = (r.next + 1) % len(r.items)
	if r.next == 0 {
		r.full = true
	}
}

// Since, ts değerinden sonraki örnekleri eskiden yeniye döndürür.
func (r *Ring) Since(ts int64) []Sample {
	r.mu.RLock()
	defer r.mu.RUnlock()
	var ordered []Sample
	if r.full {
		ordered = append(append(ordered, r.items[r.next:]...), r.items[:r.next]...)
	} else {
		ordered = append(ordered, r.items[:r.next]...)
	}
	out := make([]Sample, 0, len(ordered))
	for _, s := range ordered {
		if s.TS > ts {
			out = append(out, s)
		}
	}
	return out
}

// Latest, en son örneği döndürür.
func (r *Ring) Latest() (Sample, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if !r.full && r.next == 0 {
		return Sample{}, false
	}
	idx := (r.next - 1 + len(r.items)) % len(r.items)
	return r.items[idx], true
}

type counters struct {
	at            time.Time
	rx, tx        uint64
	readB, writeB uint64
}

// Sampler, arka planda periyodik ölçüm alır.
type Sampler struct {
	Interval time.Duration
	DiskPath string
	History  *Ring
	log      *slog.Logger
	prev     *counters
}

func NewSampler(interval time.Duration, keep time.Duration, diskPath string, log *slog.Logger) *Sampler {
	return &Sampler{
		Interval: interval,
		DiskPath: diskPath,
		History:  NewRing(int(keep / interval)),
		log:      log,
	}
}

// Run, ctx iptal edilene kadar örnekleme yapar.
func (s *Sampler) Run(ctx context.Context) {
	// CPU yüzdesi için ilk referans ölçümü.
	_, _ = cpu.Percent(0, false)
	_, _ = cpu.Percent(0, true)
	_, _ = s.Collect(ctx) // ağ/disk sayaçları için referans
	t := time.NewTicker(s.Interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			sample, err := s.Collect(ctx)
			if err != nil {
				s.log.Warn("metrik toplanamadı", "err", err)
				continue
			}
			s.History.Push(sample)
		}
	}
}

func isVirtualNIC(name string) bool {
	for _, p := range []string{"lo", "docker", "veth", "br-", "virbr", "Loopback"} {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

// Collect, anlık ölçüm alır. Yalnızca Run döngüsünden çağrılmalıdır (eşzamanlı güvenli değildir).
func (s *Sampler) Collect(ctx context.Context) (Sample, error) {
	now := time.Now()
	out := Sample{TS: now.UnixMilli()}

	if v, err := cpu.PercentWithContext(ctx, 0, false); err == nil && len(v) > 0 {
		out.CPUPercent = round2(v[0])
	}
	if v, err := cpu.PercentWithContext(ctx, 0, true); err == nil {
		out.PerCPU = make([]float64, len(v))
		for i, p := range v {
			out.PerCPU[i] = round2(p)
		}
	}
	if l, err := load.AvgWithContext(ctx); err == nil {
		out.Load1, out.Load5, out.Load15 = l.Load1, l.Load5, l.Load15
	}
	vm, err := mem.VirtualMemoryWithContext(ctx)
	if err != nil {
		return out, err
	}
	out.MemTotal, out.MemAvailable = vm.Total, vm.Available
	out.MemUsed = vm.Total - vm.Available
	if vm.Total > 0 {
		out.MemPercent = round2(float64(out.MemUsed) / float64(vm.Total) * 100)
	}
	if sw, err := mem.SwapMemoryWithContext(ctx); err == nil {
		out.SwapTotal, out.SwapUsed = sw.Total, sw.Used
	}
	if du, err := disk.UsageWithContext(ctx, s.DiskPath); err == nil {
		out.DiskTotal, out.DiskUsed, out.DiskPercent = du.Total, du.Used, round2(du.UsedPercent)
	}

	cur := counters{at: now}
	if nics, err := net.IOCountersWithContext(ctx, true); err == nil {
		for _, n := range nics {
			if isVirtualNIC(n.Name) {
				continue
			}
			cur.rx += n.BytesRecv
			cur.tx += n.BytesSent
		}
	}
	if ios, err := disk.IOCountersWithContext(ctx); err == nil {
		for _, d := range ios {
			cur.readB += d.ReadBytes
			cur.writeB += d.WriteBytes
		}
	}
	out.NetRxTotal, out.NetTxTotal = cur.rx, cur.tx
	if p := s.prev; p != nil {
		if dt := now.Sub(p.at).Seconds(); dt > 0 {
			out.NetRxBytesPerSec = rate(cur.rx, p.rx, dt)
			out.NetTxBytesPerSec = rate(cur.tx, p.tx, dt)
			out.DiskReadBytesPerSec = rate(cur.readB, p.readB, dt)
			out.DiskWriteBytesPerSec = rate(cur.writeB, p.writeB, dt)
		}
	}
	s.prev = &cur
	return out, nil
}

func rate(cur, prev uint64, dt float64) float64 {
	if cur < prev { // sayaç sıfırlandı
		return 0
	}
	return round2(float64(cur-prev) / dt)
}

func round2(v float64) float64 { return float64(int64(v*100+0.5)) / 100 }
