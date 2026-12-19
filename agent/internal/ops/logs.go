package ops

import (
	"context"

	"orion/agent/internal/hosting"
)

type siteLogParams struct {
	Name     string `json:"name"`
	RootPath string `json:"rootPath"`
	File     string `json:"file"`
	Lines    int    `json:"lines,omitempty"`
	Since    string `json:"since,omitempty"`
	Until    string `json:"until,omitempty"`
	Grep     string `json:"grep,omitempty"`
	MinLevel string `json:"minLevel,omitempty"`
	Offset   int64  `json:"offset,omitempty"`
	Inode    uint64 `json:"inode,omitempty"`
}

type appJournalParams struct {
	Host string `json:"host"`
	JournalParams
}

// RegisterLogs, site log dosyası ve uygulama günlüğü işlemlerini kaydeder.
func RegisterLogs(r *Registry, m *hosting.Manager) {
	Register(r, "site.logs", func(ctx context.Context, p siteLogParams) (hosting.SiteLogResult, error) {
		if err := linuxOnly(); err != nil {
			return hosting.SiteLogResult{}, err
		}
		if !validLevel(p.MinLevel) {
			return hosting.SiteLogResult{}, InvalidParams("geçersiz seviye: %q", p.MinLevel)
		}
		since, err := ParseTimeParam(p.Since)
		if err != nil {
			return hosting.SiteLogResult{}, err
		}
		until, err := ParseTimeParam(p.Until)
		if err != nil {
			return hosting.SiteLogResult{}, err
		}
		if p.Offset < 0 {
			return hosting.SiteLogResult{}, InvalidParams("geçersiz konum")
		}
		res, err := m.ReadSiteLog(p.Name, p.RootPath, hosting.SiteLogQuery{
			File: p.File, Lines: p.Lines, Since: since, Until: until, Grep: p.Grep,
			MinLevel: LevelRank(p.MinLevel), Offset: p.Offset, Inode: p.Inode,
		})
		return wrap(res, err)
	})
	Register(r, "app.journal", func(ctx context.Context, p appJournalParams) (JournalResult, error) {
		if err := linuxOnly(); err != nil {
			return JournalResult{}, err
		}
		if !hosting.ValidHostname(p.Host) {
			return JournalResult{}, InvalidParams("geçersiz alan adı: %q", p.Host)
		}
		return ReadJournal(ctx, hosting.UnitName(p.Host), p.JournalParams)
	})
}
