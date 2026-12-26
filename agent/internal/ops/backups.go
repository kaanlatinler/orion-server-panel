package ops

import (
	"context"

	"orion/agent/internal/hosting"
)

type backupFilesParams struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	RootPath string `json:"rootPath"`
}

type backupDBParams struct {
	ID       string `json:"id"`
	Engine   string `json:"engine,omitempty"`
	Database string `json:"database"`
}

type restoreFilesParams struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	RootPath string `json:"rootPath"`
	SHA256   string `json:"sha256"`
}

type restoreDBParams struct {
	ID       string `json:"id"`
	Engine   string `json:"engine,omitempty"`
	Database string `json:"database"`
	SHA256   string `json:"sha256"`
}

type backupRefParams struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
}

type backupPathParams struct {
	ID     string `json:"id"`
	Path   string `json:"path"`
	SHA256 string `json:"sha256,omitempty"`
}

type backupConfigParams struct {
	ID     string `json:"id"`
	SHA256 string `json:"sha256,omitempty"`
	Part   string `json:"part,omitempty"`
}

type backupInspectParams struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"`
	SHA256 string `json:"sha256"`
}

type foundRestoreParams struct {
	Path     string `json:"path"`
	Engine   string `json:"engine,omitempty"`
	Database string `json:"database"`
}

type foundExtractParams struct {
	Path string `json:"path"`
	To   string `json:"to"`
}

// RegisterBackups, yedekleme ve geri yükleme işlemlerini kaydeder.
func RegisterBackups(r *Registry, m *hosting.Manager) {
	Register(r, "backup.files.create", func(ctx context.Context, p backupFilesParams) (hosting.BackupInfo, error) {
		if err := linuxOnly(); err != nil {
			return hosting.BackupInfo{}, err
		}
		return wrap(m.BackupFiles(ctx, p.Name, p.RootPath, p.ID))
	})
	Register(r, "backup.database.create", func(ctx context.Context, p backupDBParams) (hosting.BackupInfo, error) {
		if err := linuxOnly(); err != nil {
			return hosting.BackupInfo{}, err
		}
		return wrap(m.BackupDatabase(ctx, p.Engine, p.Database, p.ID))
	})
	Register(r, "backup.files.restore", func(ctx context.Context, p restoreFilesParams) (okResult, error) {
		if err := linuxOnly(); err != nil {
			return okResult{}, err
		}
		return wrap(okResult{OK: true}, m.RestoreFiles(ctx, p.Name, p.RootPath, p.ID, p.SHA256))
	})
	Register(r, "backup.database.restore", func(ctx context.Context, p restoreDBParams) (okResult, error) {
		if err := linuxOnly(); err != nil {
			return okResult{}, err
		}
		return wrap(okResult{OK: true}, m.RestoreDatabase(ctx, p.Engine, p.Database, p.ID, p.SHA256))
	})
	Register(r, "backup.delete", func(ctx context.Context, p backupRefParams) (okResult, error) {
		return wrap(okResult{OK: true}, m.DeleteBackup(p.Kind, p.ID))
	})
	regL(r, "backup.path.create", func(ctx context.Context, p backupPathParams) (hosting.BackupInfo, error) {
		return m.BackupPathDir(ctx, p.ID, p.Path)
	})
	regL(r, "backup.path.restore", func(ctx context.Context, p backupPathParams) (okResult, error) {
		return okResult{OK: true}, m.RestorePathDir(ctx, p.ID, p.SHA256, p.Path)
	})
	regL(r, "path.stat", func(_ context.Context, p pathParams) (hosting.PathStat, error) { return m.StatPath(p.Path) })
	regL(r, "backup.config.parts", func(context.Context, Empty) ([]hosting.ConfigPart, error) { return m.ConfigParts(), nil })
	regL(r, "backup.config.create", func(ctx context.Context, p backupConfigParams) (hosting.BackupInfo, error) {
		return m.BackupConfig(ctx, p.ID)
	})
	regL(r, "backup.config.restore", func(ctx context.Context, p backupConfigParams) (okResult, error) {
		return okResult{OK: true}, m.RestoreConfig(ctx, p.ID, p.SHA256, p.Part)
	})
	regL(r, "backup.inspect", func(ctx context.Context, p backupInspectParams) (hosting.ArchiveCheck, error) {
		return m.InspectBackup(ctx, p.Kind, p.ID, p.SHA256)
	})
	regL(r, "backup.found.list", func(ctx context.Context, _ Empty) ([]hosting.FoundBackup, error) { return m.DiscoverBackups(ctx) })
	regL(r, "backup.found.inspect", func(ctx context.Context, p pathParams) (hosting.ArchiveCheck, error) {
		return m.InspectFound(ctx, p.Path)
	})
	regL(r, "backup.found.restore", func(ctx context.Context, p foundRestoreParams) (map[string]any, error) {
		n, err := m.RestoreFoundDump(ctx, p.Path, p.Engine, p.Database)
		return map[string]any{"ok": err == nil, "bytes": n}, err
	})
	regL(r, "backup.found.extract", func(ctx context.Context, p foundExtractParams) (hosting.ArchiveCheck, error) {
		return m.ExtractFound(ctx, p.Path, p.To)
	})
}
