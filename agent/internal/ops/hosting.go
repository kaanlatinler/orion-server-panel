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

type hostnameParams struct {
	Hostname string `json:"hostname"`
}

type pathParams struct {
	Path string `json:"path"`
}

type idParams struct {
	ID string `json:"id"`
}

type nginxWriteParams struct {
	Path    string `json:"path"`
	Content string `json:"content"`
	SHA256  string `json:"sha256"`
}

type nginxCreateParams struct {
	Name    string `json:"name"`
	Content string `json:"content"`
	Enable  bool   `json:"enable"`
}

type nginxEnableParams struct {
	Path    string `json:"path"`
	Enabled bool   `json:"enabled"`
}

type snapshotListParams struct {
	Path  string `json:"path"`
	Limit int    `json:"limit"`
}

type attachParams struct {
	Hostname   string `json:"hostname"`
	Name       string `json:"name"`
	ForceHTTPS bool   `json:"forceHttps"`
}

type extPrecheckParams struct {
	Hostname    string   `json:"hostname"`
	ExpectedIPs []string `json:"expectedIps"`
}

// regL, yalnızca Linux'ta çalışan ve hosting hatalarını çeviren bir işlem kaydeder.
func regL[P any, R any](r *Registry, name string, fn func(ctx context.Context, p P) (R, error)) {
	Register(r, name, func(ctx context.Context, p P) (R, error) {
		if err := linuxOnly(); err != nil {
			var zero R
			return zero, err
		}
		return wrap(fn(ctx, p))
	})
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
	regL(r, "site.external.update", func(ctx context.Context, p hosting.SiteEdit) (hosting.ConfigChange, error) {
		return m.EditExternalSite(ctx, p)
	})
	regL(r, "site.external.remove", func(ctx context.Context, p hostnameParams) (hosting.ConfigChange, error) {
		return m.RemoveExternalSite(ctx, p.Hostname)
	})
	regL(r, "nginx.files", func(ctx context.Context, _ Empty) ([]hosting.NginxFile, error) { return m.NginxFiles() })
	regL(r, "nginx.read", func(ctx context.Context, p pathParams) (hosting.NginxContent, error) { return m.ReadNginxFile(p.Path) })
	regL(r, "nginx.write", func(ctx context.Context, p nginxWriteParams) (hosting.ConfigChange, error) {
		return m.WriteNginxFile(ctx, p.Path, p.Content, p.SHA256)
	})
	regL(r, "nginx.create", func(ctx context.Context, p nginxCreateParams) (hosting.ConfigChange, error) {
		return m.CreateNginxFile(ctx, p.Name, p.Content, p.Enable)
	})
	regL(r, "nginx.enable", func(ctx context.Context, p nginxEnableParams) (hosting.ConfigChange, error) {
		return m.SetNginxFileEnabled(ctx, p.Path, p.Enabled)
	})
	regL(r, "nginx.remove", func(ctx context.Context, p pathParams) (hosting.ConfigChange, error) {
		return m.RemoveNginxFile(ctx, p.Path)
	})
	regL(r, "config.snapshots", func(ctx context.Context, p snapshotListParams) ([]hosting.ConfigSnapshot, error) {
		return m.ConfigSnapshots(p.Path, p.Limit)
	})
	regL(r, "config.snapshot.read", func(ctx context.Context, p idParams) (hosting.SnapshotContent, error) { return m.ReadSnapshot(p.ID) })
	regL(r, "config.snapshot.restore", func(ctx context.Context, p idParams) (hosting.ConfigChange, error) {
		return m.RestoreSnapshot(ctx, p.ID)
	})
	regL(r, "cert.list", func(ctx context.Context, _ Empty) ([]hosting.CertItem, error) { return m.Certificates() })
	regL(r, "cert.renew", func(ctx context.Context, p renewParams) (hosting.CertItem, error) {
		return m.RenewCert(ctx, p.Name, p.Force)
	})
	regL(r, "cert.delete", func(ctx context.Context, p certNameParams) (map[string]bool, error) {
		return map[string]bool{"ok": true}, m.DeleteCert(ctx, p.Name)
	})
	regL(r, "cert.attach", func(ctx context.Context, p attachParams) (hosting.ConfigChange, error) {
		return m.AttachCert(ctx, p.Hostname, p.Name, p.ForceHTTPS)
	})
	regL(r, "site.external.ssl.precheck", func(ctx context.Context, p extPrecheckParams) ([]hosting.PrecheckResult, error) {
		return m.PrecheckExternal(ctx, p.Hostname, p.ExpectedIPs)
	})
	regL(r, "site.external.ssl.issue", func(ctx context.Context, p hosting.ExternalIssue) (hosting.CertItem, error) {
		return m.IssueExternal(ctx, p)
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
