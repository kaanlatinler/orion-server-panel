package ops

import (
	"bufio"
	"context"
	"encoding/json"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"orion/agent/internal/execx"
)

// ServiceActionParams, bir servis üzerinde yapılacak işlemdir.
type ServiceActionParams struct {
	Name   string `json:"name"`
	Action string `json:"action"`
}

// ServiceActionResult, işlem sonrası servis durumudur.
type ServiceActionResult struct {
	Service ServiceStatus `json:"service"`
	Message string        `json:"message,omitempty"`
}

// JournalParams, systemd günlüğü sorgusudur.
type JournalParams struct {
	Name     string `json:"name"`
	Lines    int    `json:"lines,omitempty"`
	Since    string `json:"since,omitempty"`
	Until    string `json:"until,omitempty"`
	Grep     string `json:"grep,omitempty"`
	MinLevel string `json:"minLevel,omitempty"`
	Cursor   string `json:"cursor,omitempty"`
}

// LogLine, tek bir log satırıdır (journal veya dosya).
type LogLine struct {
	Time  string `json:"time,omitempty"`
	Level string `json:"level"`
	Text  string `json:"text"`
}

// JournalResult, günlük sorgusunun sonucudur. Cursor, canlı takip için bir sonraki sorguda gönderilir.
type JournalResult struct {
	Lines     []LogLine `json:"lines"`
	Cursor    string    `json:"cursor,omitempty"`
	Truncated bool      `json:"truncated"`
}

var cursorRe = regexp.MustCompile(`^[A-Za-z0-9=;_\-]{1,512}$`)

// LevelRank, seviye adını sıraya çevirir (büyük = daha önemli).
func LevelRank(l string) int {
	switch l {
	case "error":
		return 3
	case "warn":
		return 2
	case "info":
		return 1
	default:
		return 0
	}
}

func validLevel(l string) bool {
	return l == "" || l == "debug" || l == "info" || l == "warn" || l == "error"
}

// ParseTimeParam, RFC3339 zaman parametresini doğrular.
func ParseTimeParam(v string) (time.Time, error) {
	if v == "" {
		return time.Time{}, nil
	}
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		return time.Time{}, InvalidParams("geçersiz tarih: %q (RFC3339 bekleniyor)", v)
	}
	return t, nil
}

// RegisterServiceControl, servis başlat/durdur/yeniden başlat ve günlük işlemlerini kaydeder.
func RegisterServiceControl(r *Registry, d *Deps) {
	Register(r, "service.action", func(ctx context.Context, p ServiceActionParams) (ServiceActionResult, error) {
		if runtime.GOOS != "linux" {
			return ServiceActionResult{}, Unsupported("servis yönetimi yalnızca Linux (systemd) üzerinde desteklenir")
		}
		if !d.Config.ServiceAllowed(p.Name) {
			return ServiceActionResult{}, InvalidParams("bu servis panelden yönetilemez: %q", p.Name)
		}
		switch p.Action {
		case "start", "stop", "restart", "reload":
		default:
			return ServiceActionResult{}, InvalidParams("geçersiz işlem: %q", p.Action)
		}
		if p.Action == "stop" && d.Config.ServiceCritical(p.Name) {
			return ServiceActionResult{}, Failed("%s panelin çalışması veya sunucuya erişim için gerekli; panelden durdurulamaz. Yeniden başlatabilirsiniz.", p.Name)
		}
		if p.Action != "stop" {
			if err := preflight(ctx, p.Name); err != nil {
				return ServiceActionResult{}, err
			}
		}
		args := []string{p.Action}
		// Panelin kendi servisleri: istek yanıtlanabilsin diye beklemeden kuyruğa alınır.
		selfService := p.Name == "orion-api" || p.Name == "orion-web"
		if selfService {
			args = append(args, "--no-block")
		}
		args = append(args, p.Name+".service")
		res, err := execx.Run(ctx, 90*time.Second, "systemctl", args...)
		if err != nil {
			return ServiceActionResult{}, Failed("systemctl çalıştırılamadı: %v", err)
		}
		if res.ExitCode != 0 {
			msg := strings.TrimSpace(res.Stderr)
			if msg == "" {
				msg = strings.TrimSpace(res.Stdout)
			}
			return ServiceActionResult{}, Failed("%s %s başarısız: %s", p.Name, actionTR(p.Action), msg)
		}
		out := ServiceActionResult{}
		if selfService {
			out.Message = "İşlem kuyruğa alındı. Panel birkaç saniye içinde yeniden bağlanacak."
		}
		if list, err := showServices(ctx, []string{p.Name}); err == nil && len(list) == 1 {
			out.Service = list[0]
			out.Service.Critical = d.Config.ServiceCritical(p.Name)
		} else {
			out.Service = ServiceStatus{Name: p.Name}
		}
		return out, nil
	})

	Register(r, "service.logs", func(ctx context.Context, p JournalParams) (JournalResult, error) {
		if runtime.GOOS != "linux" {
			return JournalResult{}, Unsupported("servis günlükleri yalnızca Linux (systemd) üzerinde desteklenir")
		}
		if !d.Config.ServiceAllowed(p.Name) {
			return JournalResult{}, InvalidParams("bu servisin günlüğü görüntülenemez: %q", p.Name)
		}
		return ReadJournal(ctx, p.Name, p)
	})
}

func actionTR(a string) string {
	switch a {
	case "start":
		return "başlatma"
	case "stop":
		return "durdurma"
	case "restart":
		return "yeniden başlatma"
	default:
		return "yeniden yükleme"
	}
}

var phpFpmRe = regexp.MustCompile(`^php([0-9]\.[0-9])-fpm$`)

// preflight, yapılandırması bozuk bir servisin yeniden başlatılıp düşmesini önler.
func preflight(ctx context.Context, name string) error {
	var bin string
	var args []string
	switch {
	case name == "nginx":
		bin, args = "nginx", []string{"-t", "-q"}
	case name == "ssh":
		bin, args = "sshd", []string{"-t"}
	case phpFpmRe.MatchString(name):
		bin, args = "php-fpm"+phpFpmRe.FindStringSubmatch(name)[1], []string{"-t"}
	default:
		return nil
	}
	if _, err := execx.Resolve(bin); err != nil {
		return nil // test aracı yoksa atla
	}
	res, err := execx.Run(ctx, 30*time.Second, bin, args...)
	if err != nil {
		return Failed("yapılandırma testi çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		return Failed("%s yapılandırma testi başarısız, işlem yapılmadı: %s", name, strings.TrimSpace(res.Stderr+" "+res.Stdout))
	}
	return nil
}

// journalEntry, journalctl -o json çıktısındaki bir kayıttır.
type journalEntry struct {
	Cursor   string          `json:"__CURSOR"`
	Realtime string          `json:"__REALTIME_TIMESTAMP"`
	Priority string          `json:"PRIORITY"`
	Message  json.RawMessage `json:"MESSAGE"`
}

func journalMessage(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var b []byte
	var ints []int
	if json.Unmarshal(raw, &ints) == nil {
		b = make([]byte, len(ints))
		for i, v := range ints {
			b[i] = byte(v)
		}
		return strings.ToValidUTF8(string(b), "�")
	}
	return string(raw)
}

func priorityLevel(p string) string {
	n, err := strconv.Atoi(p)
	if err != nil {
		return "info"
	}
	switch {
	case n <= 3:
		return "error"
	case n == 4:
		return "warn"
	case n <= 6:
		return "info"
	default:
		return "debug"
	}
}

const journalScanMax = 20000

// ReadJournal, bir systemd biriminin günlüğünü filtreleyerek okur. Arama ve seviye
// filtresi agent içinde uygulanır; kullanıcı girdisi journalctl'e desen olarak verilmez.
func ReadJournal(ctx context.Context, unit string, p JournalParams) (JournalResult, error) {
	if p.Lines <= 0 || p.Lines > 5000 {
		p.Lines = 500
	}
	if !validLevel(p.MinLevel) {
		return JournalResult{}, InvalidParams("geçersiz seviye: %q", p.MinLevel)
	}
	if len(p.Grep) > 200 {
		return JournalResult{}, InvalidParams("arama metni çok uzun")
	}
	since, err := ParseTimeParam(p.Since)
	if err != nil {
		return JournalResult{}, err
	}
	until, err := ParseTimeParam(p.Until)
	if err != nil {
		return JournalResult{}, err
	}
	args := []string{"--unit", unit + ".service", "--no-pager", "--output", "json"}
	filtering := p.Grep != "" || (p.MinLevel != "" && p.MinLevel != "debug")
	switch {
	case p.Cursor != "":
		if !cursorRe.MatchString(p.Cursor) {
			return JournalResult{}, InvalidParams("geçersiz cursor")
		}
		args = append(args, "--after-cursor", p.Cursor, "--lines", strconv.Itoa(journalScanMax))
	case filtering:
		args = append(args, "--lines", strconv.Itoa(journalScanMax))
	default:
		args = append(args, "--lines", strconv.Itoa(p.Lines))
	}
	if !since.IsZero() {
		args = append(args, "--since", "@"+strconv.FormatInt(since.Unix(), 10))
	}
	if !until.IsZero() {
		args = append(args, "--until", "@"+strconv.FormatInt(until.Unix(), 10))
	}
	res, err := execx.Run(ctx, 30*time.Second, "journalctl", args...)
	if err != nil {
		return JournalResult{}, Failed("journalctl çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 && strings.TrimSpace(res.Stdout) == "" {
		return JournalResult{}, Failed("günlük okunamadı: %s", strings.TrimSpace(res.Stderr))
	}
	return ParseJournal(res.Stdout, p), nil
}

// ParseJournal, journalctl JSON çıktısını filtreler ve son p.Lines kaydı döndürür.
func ParseJournal(out string, p JournalParams) JournalResult {
	grep := strings.ToLower(p.Grep)
	min := LevelRank(p.MinLevel)
	result := JournalResult{Lines: []LogLine{}, Cursor: p.Cursor}
	sc := bufio.NewScanner(strings.NewReader(out))
	sc.Buffer(make([]byte, 0, 64*1024), 4<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "{") {
			continue
		}
		var e journalEntry
		if json.Unmarshal([]byte(line), &e) != nil {
			continue
		}
		if e.Cursor != "" {
			result.Cursor = e.Cursor
		}
		l := LogLine{Level: priorityLevel(e.Priority), Text: journalMessage(e.Message)}
		if us, err := strconv.ParseInt(e.Realtime, 10, 64); err == nil {
			l.Time = time.UnixMicro(us).UTC().Format(time.RFC3339)
		}
		if min > 0 && LevelRank(l.Level) < min {
			continue
		}
		if grep != "" && !strings.Contains(strings.ToLower(l.Text), grep) {
			continue
		}
		result.Lines = append(result.Lines, l)
	}
	if len(result.Lines) > p.Lines {
		result.Lines = result.Lines[len(result.Lines)-p.Lines:]
		result.Truncated = true
	}
	return result
}
