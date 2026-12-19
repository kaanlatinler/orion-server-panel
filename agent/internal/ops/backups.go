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
	Database string `json:"database"`
	SHA256   string `json:"sha256"`
}

type backupRefParams struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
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
		return wrap(m.BackupDatabase(ctx, p.Database, p.ID))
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
		return wrap(okResult{OK: true}, m.RestoreDatabase(ctx, p.Database, p.ID, p.SHA256))
	})
	Register(r, "backup.delete", func(ctx context.Context, p backupRefParams) (okResult, error) {
		return wrap(okResult{OK: true}, m.DeleteBackup(p.Kind, p.ID))
	})
}
