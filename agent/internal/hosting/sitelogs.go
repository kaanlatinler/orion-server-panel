package hosting

import (
	"bytes"
	"regexp"
	"strings"
	"time"
)

// SiteLogFiles, bir sitenin logs dizininde okunabilecek dosyaların tam listesidir.
// Kullanıcıdan dosya yolu alınmaz; yalnızca bu anahtarlardan biri seçilir.
var SiteLogFiles = map[string]string{
	"access": "access.log",
	"error":  "error.log",
	"php":    "php-error.log",
}

// SiteLogQuery, site log dosyası sorgusudur.
type SiteLogQuery struct {
	File     string
	Lines    int
	Since    time.Time
	Until    time.Time
	Grep     string
	MinLevel int
	// Offset > 0 ise canlı takip: yalnızca bu konumdan sonra eklenen satırlar döner.
	Offset int64
	Inode  uint64
}

// SiteLogLine, tek log satırıdır.
type SiteLogLine struct {
	Time  string `json:"time,omitempty"`
	Level string `json:"level"`
	Text  string `json:"text"`
}

// SiteLogResult, site log okumasının sonucudur.
type SiteLogResult struct {
	Lines     []SiteLogLine `json:"lines"`
	Offset    int64         `json:"offset"`
	Inode     uint64        `json:"inode"`
	Size      int64         `json:"size"`
	Exists    bool          `json:"exists"`
	Truncated bool          `json:"truncated"`
	Rotated   bool          `json:"rotated"`
}

var (
	accessTimeRe = regexp.MustCompile(`\[(\d{2}/[A-Za-z]{3}/\d{4}:\d{2}:\d{2}:\d{2} [+-]\d{4})\]`)
	accessCodeRe = regexp.MustCompile(`" (\d{3}) `)
	errorTimeRe  = regexp.MustCompile(`^(\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2}) \[([a-z]+)\]`)
	phpTimeRe    = regexp.MustCompile(`^\[(\d{2}-[A-Za-z]{3}-\d{4} \d{2}:\d{2}:\d{2})(?: ([A-Za-z_/+\-0-9]+))?\]`)
)

// ParseLogLine, bir log satırından zaman ve seviyeyi çıkarır (bilinmiyorsa sıfır zaman).
func ParseLogLine(kind, line string) (time.Time, string) {
	switch kind {
	case "access":
		var t time.Time
		if m := accessTimeRe.FindStringSubmatch(line); m != nil {
			t, _ = time.Parse("02/Jan/2006:15:04:05 -0700", m[1])
		}
		level := "info"
		if m := accessCodeRe.FindStringSubmatch(line); m != nil {
			switch m[1][0] {
			case '5':
				level = "error"
			case '4':
				level = "warn"
			}
		}
		return t, level
	case "error":
		if m := errorTimeRe.FindStringSubmatch(line); m != nil {
			t, _ := time.ParseInLocation("2006/01/02 15:04:05", m[1], time.Local)
			switch m[2] {
			case "debug":
				return t, "debug"
			case "info", "notice":
				return t, "info"
			case "warn":
				return t, "warn"
			default:
				return t, "error"
			}
		}
	case "php":
		if m := phpTimeRe.FindStringSubmatch(line); m != nil {
			loc := time.Local
			if m[2] != "" {
				if l, err := time.LoadLocation(m[2]); err == nil {
					loc = l
				}
			}
			t, _ := time.ParseInLocation("02-Jan-2006 15:04:05", m[1], loc)
			low := strings.ToLower(line)
			switch {
			case strings.Contains(low, "warning") || strings.Contains(low, "deprecated") || strings.Contains(low, "notice"):
				return t, "warn"
			default:
				return t, "error"
			}
		}
	}
	return time.Time{}, ""
}

// FilterLogLines, satırları ayrıştırır ve sorgu filtrelerini uygular. Zaman damgası
// olmayan satırlar (ör. yığın izi devamı) bir önceki satırın zaman ve seviyesini alır.
func FilterLogLines(kind string, data []byte, q SiteLogQuery) []SiteLogLine {
	grep := strings.ToLower(q.Grep)
	lines := []SiteLogLine{}
	var lastT time.Time
	lastLevel := "info"
	for _, raw := range bytes.Split(data, []byte{'\n'}) {
		if len(raw) == 0 {
			continue
		}
		text := strings.ToValidUTF8(string(raw), "�")
		if len(text) > 8192 {
			text = text[:8192] + "…"
		}
		t, level := ParseLogLine(kind, text)
		if level == "" {
			t, level = lastT, lastLevel
		} else {
			lastT, lastLevel = t, level
		}
		if !q.Since.IsZero() && (t.IsZero() || t.Before(q.Since)) {
			continue
		}
		if !q.Until.IsZero() && (t.IsZero() || t.After(q.Until)) {
			continue
		}
		if q.MinLevel > 0 && levelRank(level) < q.MinLevel {
			continue
		}
		if grep != "" && !strings.Contains(strings.ToLower(text), grep) {
			continue
		}
		l := SiteLogLine{Level: level, Text: text}
		if !t.IsZero() {
			l.Time = t.UTC().Format(time.RFC3339)
		}
		lines = append(lines, l)
	}
	return lines
}

func levelRank(l string) int {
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
