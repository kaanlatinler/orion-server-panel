//go:build !linux

package hosting

import (
	"context"
	"errors"
)

func freeBytes(string) (int64, error) { return 0, errors.New("desteklenmiyor") }

// RestoreFiles yalnızca Linux'ta desteklenir.
func (m *Manager) RestoreFiles(ctx context.Context, name, rootPath, id, sum string) error {
	return opErr("geri yükleme yalnızca Linux üzerinde desteklenir")
}
