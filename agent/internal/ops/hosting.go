package ops

import (
	"context"
	"runtime"

	"orion/agent/internal/hosting"
)

type siteRemoveParams struct {
	Name         string `json:"name"`
	RootPath     string `json:"rootPath"`
	ArchiveFiles bool   `json:"archiveFiles"`
}

type certNameParams struct {
	Name string `json:"name"`
}

type precheckParams struct {
	Names       []string `json:"names"`
	ExpectedIPs []string `json:"expectedIps"`
}

type renewParams struct {
	Name  string `json:"name"`
	Force bool   `json:"force"`
}

// wrap, hosting hatalarını yapılandırılmış agent hatasına çevirir.
func wrap[R any](r R, err error) (R, error) {
	if err == nil {
		return r, nil
	}
	if oe, ok := hosting.IsOpError(err); ok {
		return r, Failed("%s", oe.Msg)
	}
	return r, err
}

func linuxOnly() error {
	if runtime.GOOS != "linux" {
		return Unsupported("site ve SSL yönetimi yalnızca Linux sunucularda desteklenir")
	}
	return nil
}

// RegisterHosting, site (Nginx) ve SSL işlemlerini kaydeder.
func RegisterHosting(r *Registry, m *hosting.Manager) {
	Register(r, "site.apply", func(ctx context.Context, p hosting.SiteSpec) (hosting.ApplyResult, error) {
		if err := linuxOnly(); err != nil {
			return hosting.ApplyResult{}, err
		}
		return wrap(m.Apply(ctx, p))
	})
	Register(r, "site.remove", func(ctx context.Context, p siteRemoveParams) (hosting.RemoveResult, error) {
		if err := linuxOnly(); err != nil {
			return hosting.RemoveResult{}, err
		}
		return wrap(m.Remove(ctx, p.Name, p.RootPath, p.ArchiveFiles))
	})
	Register(r, "site.external.list", func(ctx context.Context, p Empty) ([]hosting.ExternalSite, error) {
		if err := linuxOnly(); err != nil {
			return nil, err
		}
		return wrap(m.ExternalSites())
	})
	Register(r, "ssl.info", func(ctx context.Context, p certNameParams) (hosting.CertInfo, error) {
		return wrap(m.CertInfo(p.Name))
	})
	Register(r, "ssl.precheck", func(ctx context.Context, p precheckParams) ([]hosting.PrecheckResult, error) {
		if err := linuxOnly(); err != nil {
			return nil, err
		}
		return wrap(m.Precheck(ctx, p.Names, p.ExpectedIPs))
	})
	Register(r, "ssl.issue", func(ctx context.Context, p hosting.IssueParams) (hosting.CertInfo, error) {
		if err := linuxOnly(); err != nil {
			return hosting.CertInfo{}, err
		}
		return wrap(m.Issue(ctx, p))
	})
	Register(r, "ssl.renew", func(ctx context.Context, p renewParams) (hosting.CertInfo, error) {
		if err := linuxOnly(); err != nil {
			return hosting.CertInfo{}, err
		}
		return wrap(m.Renew(ctx, p.Name, p.Force))
	})
	Register(r, "ssl.delete", func(ctx context.Context, p certNameParams) (map[string]bool, error) {
		if err := linuxOnly(); err != nil {
			return nil, err
		}
		_, err := wrap(struct{}{}, m.Delete(ctx, p.Name))
		return map[string]bool{"ok": err == nil}, err
	})
}
