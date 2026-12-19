package ops

import (
	"context"

	"orion/agent/internal/hosting"
)

type dbParams struct {
	Name      string `json:"name"`
	Charset   string `json:"charset,omitempty"`
	Collation string `json:"collation,omitempty"`
}

type dbUserParams struct {
	User     string `json:"user"`
	Host     string `json:"host"`
	Password string `json:"password,omitempty"`
}

type dbGrantParams struct {
	User     string `json:"user"`
	Host     string `json:"host"`
	Database string `json:"database"`
	Level    string `json:"level,omitempty"`
}

type dbImportParams struct {
	Name   string `json:"name"`
	Source string `json:"source"`
}

// RegisterDatabases, MySQL yönetim işlemlerini kaydeder.
func RegisterDatabases(r *Registry, m *hosting.Manager) {
	Register(r, "db.list", func(ctx context.Context, _ struct{}) (hosting.DBOverview, error) {
		return wrap(m.DBList(ctx))
	})
	Register(r, "db.create", func(ctx context.Context, p dbParams) (okResult, error) {
		return ok(m.DBCreate(ctx, p.Name, p.Charset, p.Collation))
	})
	Register(r, "db.drop", func(ctx context.Context, p dbParams) (okResult, error) {
		return ok(m.DBDrop(ctx, p.Name))
	})
	Register(r, "db.user.create", func(ctx context.Context, p dbUserParams) (okResult, error) {
		return ok(m.DBUserCreate(ctx, p.User, p.Host, p.Password))
	})
	Register(r, "db.user.drop", func(ctx context.Context, p dbUserParams) (okResult, error) {
		return ok(m.DBUserDrop(ctx, p.User, p.Host))
	})
	Register(r, "db.user.password", func(ctx context.Context, p dbUserParams) (okResult, error) {
		return ok(m.DBUserPassword(ctx, p.User, p.Host, p.Password))
	})
	Register(r, "db.grant", func(ctx context.Context, p dbGrantParams) (okResult, error) {
		return ok(m.DBGrant(ctx, p.User, p.Host, p.Database, p.Level))
	})
	Register(r, "db.revoke", func(ctx context.Context, p dbGrantParams) (okResult, error) {
		return ok(m.DBRevoke(ctx, p.User, p.Host, p.Database))
	})
	Register(r, "db.export", func(ctx context.Context, p dbParams) (map[string]any, error) {
		return wrap(m.DBExport(ctx, p.Name))
	})
	Register(r, "db.import", func(ctx context.Context, p dbImportParams) (map[string]any, error) {
		return wrap(m.DBImport(ctx, p.Name, p.Source))
	})
}
