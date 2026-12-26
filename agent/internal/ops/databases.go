package ops

import (
	"context"

	"orion/agent/internal/hosting"
)

type dbParams struct {
	// Engine: "mysql" (varsayılan; MariaDB dahil) veya "postgres".
	Engine    string `json:"engine,omitempty"`
	Name      string `json:"name"`
	Charset   string `json:"charset,omitempty"`
	Collation string `json:"collation,omitempty"`
	Owner     string `json:"owner,omitempty"`
	NewName   string `json:"newName,omitempty"`
}

type dbUserParams struct {
	Engine   string `json:"engine,omitempty"`
	User     string `json:"user"`
	Host     string `json:"host"`
	Password string `json:"password,omitempty"`
}

type dbGrantParams struct {
	Engine   string `json:"engine,omitempty"`
	User     string `json:"user"`
	Host     string `json:"host"`
	Database string `json:"database"`
	Level    string `json:"level,omitempty"`
}

type dbImportParams struct {
	Engine string `json:"engine,omitempty"`
	Name   string `json:"name"`
	Source string `json:"source"`
}

type engineParams struct {
	Engine string `json:"engine,omitempty"`
}

// byEngine, işlemi ilgili veritabanı motoruna yönlendirir.
func byEngine(engine string, mysql, postgres func() error) (okResult, error) {
	switch engine {
	case "", "mysql":
		return ok(mysql())
	case "postgres":
		return ok(postgres())
	}
	return okResult{}, InvalidParams("desteklenmeyen veritabanı türü: %q", engine)
}

// RegisterDatabases, MySQL/MariaDB ve PostgreSQL yönetim işlemlerini kaydeder.
func RegisterDatabases(r *Registry, m *hosting.Manager) {
	Register(r, "db.engines", func(ctx context.Context, _ Empty) ([]hosting.DBEngine, error) {
		return m.DBEngines(ctx), nil
	})
	Register(r, "db.list", func(ctx context.Context, p engineParams) (hosting.DBOverview, error) {
		if p.Engine == "postgres" {
			return wrap(m.PGList(ctx))
		}
		return wrap(m.DBList(ctx))
	})
	Register(r, "db.create", func(ctx context.Context, p dbParams) (okResult, error) {
		return byEngine(p.Engine, func() error { return m.DBCreate(ctx, p.Name, p.Charset, p.Collation) }, func() error { return m.PGCreate(ctx, p.Name, p.Owner) })
	})
	Register(r, "db.alter", func(ctx context.Context, p dbParams) (okResult, error) {
		return byEngine(p.Engine, func() error { return m.DBAlter(ctx, p.Name, p.Charset, p.Collation) }, func() error { return m.PGAlter(ctx, p.Name, p.NewName, p.Owner) })
	})
	Register(r, "db.drop", func(ctx context.Context, p dbParams) (okResult, error) {
		return byEngine(p.Engine, func() error { return m.DBDrop(ctx, p.Name) }, func() error { return m.PGDrop(ctx, p.Name) })
	})
	Register(r, "db.user.create", func(ctx context.Context, p dbUserParams) (okResult, error) {
		return byEngine(p.Engine, func() error { return m.DBUserCreate(ctx, p.User, p.Host, p.Password) }, func() error { return m.PGUserCreate(ctx, p.User, p.Password) })
	})
	Register(r, "db.user.drop", func(ctx context.Context, p dbUserParams) (okResult, error) {
		return byEngine(p.Engine, func() error { return m.DBUserDrop(ctx, p.User, p.Host) }, func() error { return m.PGUserDrop(ctx, p.User) })
	})
	Register(r, "db.user.password", func(ctx context.Context, p dbUserParams) (okResult, error) {
		return byEngine(p.Engine, func() error { return m.DBUserPassword(ctx, p.User, p.Host, p.Password) }, func() error { return m.PGUserPassword(ctx, p.User, p.Password) })
	})
	Register(r, "db.grant", func(ctx context.Context, p dbGrantParams) (okResult, error) {
		return byEngine(p.Engine, func() error { return m.DBGrant(ctx, p.User, p.Host, p.Database, p.Level) }, func() error { return m.PGGrant(ctx, p.User, p.Database, p.Level) })
	})
	Register(r, "db.revoke", func(ctx context.Context, p dbGrantParams) (okResult, error) {
		return byEngine(p.Engine, func() error { return m.DBRevoke(ctx, p.User, p.Host, p.Database) }, func() error { return m.PGRevoke(ctx, p.User, p.Database) })
	})
	Register(r, "db.export", func(ctx context.Context, p dbParams) (map[string]any, error) {
		return wrap(m.DBExport(ctx, p.Engine, p.Name))
	})
	Register(r, "db.import", func(ctx context.Context, p dbImportParams) (map[string]any, error) {
		return wrap(m.DBImport(ctx, p.Engine, p.Name, p.Source))
	})
}
