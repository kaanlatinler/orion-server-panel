package ops

import (
	"context"
	"fmt"
	"net"
	"time"

	"orion/agent/internal/hosting"
)

type nameParams struct {
	Name string `json:"name"`
}

type appActionParams struct {
	Name   string `json:"name"`
	Action string `json:"action"`
}

type appLogsParams struct {
	Name  string `json:"name"`
	Lines int    `json:"lines"`
}

type jobStatusParams struct {
	ID     string `json:"id"`
	Offset int    `json:"offset"`
}

type jobIDParams struct {
	ID string `json:"id"`
}

type nodeInstallParams struct {
	Major int `json:"major"`
}

type portParams struct {
	Port int `json:"port"`
}

type okResult struct {
	OK bool `json:"ok"`
}

type jobStarted struct {
	JobID string `json:"jobId"`
}

func ok(err error) (okResult, error) {
	_, err = wrap(struct{}{}, err)
	return okResult{OK: err == nil}, err
}

// RegisterWebsites, web sitesi yayınlama işlemlerini (PHP, uygulamalar, deploy, yükleme) kaydeder.
func RegisterWebsites(r *Registry, m *hosting.Manager) {
	Register(r, "php.versions", func(ctx context.Context, _ struct{}) ([]hosting.PHPVersion, error) {
		if err := linuxOnly(); err != nil {
			return nil, err
		}
		return wrap(m.PHPVersions(ctx))
	})
	Register(r, "php.pool.apply", func(ctx context.Context, p hosting.PoolParams) (okResult, error) {
		if err := linuxOnly(); err != nil {
			return okResult{}, err
		}
		return ok(m.ApplyPool(ctx, p))
	})
	Register(r, "php.pool.remove", func(ctx context.Context, p nameParams) (okResult, error) {
		if err := linuxOnly(); err != nil {
			return okResult{}, err
		}
		return ok(m.RemovePool(ctx, p.Name))
	})
	Register(r, "runtime.list", func(ctx context.Context, _ struct{}) ([]hosting.Runtime, error) {
		return m.Runtimes(ctx), nil
	})
	Register(r, "runtime.node.install", func(ctx context.Context, p nodeInstallParams) (jobStarted, error) {
		if err := linuxOnly(); err != nil {
			return jobStarted{}, err
		}
		id, err := m.Jobs.Start("node-install", fmt.Sprintf("node:%d", p.Major), 20*time.Minute, func(ctx context.Context, j *hosting.Job) (any, error) {
			return m.InstallNode(ctx, j, p.Major)
		})
		return wrap(jobStarted{JobID: id}, err)
	})
	Register(r, "app.apply", func(ctx context.Context, p hosting.AppSpec) (hosting.AppResult, error) {
		if err := linuxOnly(); err != nil {
			return hosting.AppResult{}, err
		}
		return wrap(m.ApplyApp(ctx, p))
	})
	Register(r, "app.action", func(ctx context.Context, p appActionParams) (okResult, error) {
		if err := linuxOnly(); err != nil {
			return okResult{}, err
		}
		return ok(m.AppAction(ctx, p.Name, p.Action))
	})
	Register(r, "app.status", func(ctx context.Context, p nameParams) (hosting.AppStatus, error) {
		if err := linuxOnly(); err != nil {
			return hosting.AppStatus{}, err
		}
		return wrap(m.AppStatusOf(ctx, p.Name))
	})
	Register(r, "app.logs", func(ctx context.Context, p appLogsParams) (map[string]string, error) {
		if err := linuxOnly(); err != nil {
			return nil, err
		}
		out, err := m.AppLogs(ctx, p.Name, p.Lines)
		return wrap(map[string]string{"log": out}, err)
	})
	Register(r, "app.remove", func(ctx context.Context, p nameParams) (okResult, error) {
		if err := linuxOnly(); err != nil {
			return okResult{}, err
		}
		return ok(m.RemoveApp(ctx, p.Name))
	})
	Register(r, "site.deploy", func(ctx context.Context, p hosting.DeployParams) (jobStarted, error) {
		if err := linuxOnly(); err != nil {
			return jobStarted{}, err
		}
		id, err := m.Deploy(p)
		return wrap(jobStarted{JobID: id}, err)
	})
	Register(r, "site.upload", func(ctx context.Context, p hosting.UploadParams) (hosting.UploadResult, error) {
		if err := linuxOnly(); err != nil {
			return hosting.UploadResult{}, err
		}
		return wrap(m.Upload(ctx, p))
	})
	Register(r, "job.status", func(ctx context.Context, p jobStatusParams) (hosting.JobStatus, error) {
		return wrap(m.Jobs.Status(p.ID, p.Offset))
	})
	Register(r, "job.cancel", func(ctx context.Context, p jobIDParams) (okResult, error) {
		return ok(m.Jobs.Cancel(p.ID))
	})
	Register(r, "port.check", func(ctx context.Context, p portParams) (map[string]bool, error) {
		if p.Port < 1024 || p.Port > 65535 {
			return nil, InvalidParams("port 1024-65535 arasında olmalı")
		}
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p.Port))
		if err == nil {
			_ = ln.Close()
		}
		return map[string]bool{"free": err == nil}, nil
	})
}
