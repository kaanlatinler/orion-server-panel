package ops

import (
	"context"
	"encoding/json"

	"orion/agent/internal/hosting"
)

// fsParams, dosya yöneticisi işlemlerinin ortak parametreleridir.
type fsParams struct {
	Name     string   `json:"name"`
	RootPath string   `json:"rootPath"`
	Path     string   `json:"path"`
	Paths    []string `json:"paths,omitempty"`
	To       string   `json:"to,omitempty"`
	Content  *string  `json:"content,omitempty"`
	Create   bool     `json:"create,omitempty"`
}

// RegisterFiles, dosya yöneticisi işlemlerini kaydeder. Her işlem site kullanıcısı olarak,
// site köküne hapsedilmiş bir yardımcı süreçte çalışır.
func RegisterFiles(r *Registry, m *hosting.Manager) {
	for _, action := range []string{"list", "read", "write", "mkdir", "delete", "rename", "zip", "unzip"} {
		action := action
		Register(r, "fs."+action, func(ctx context.Context, p fsParams) (json.RawMessage, error) {
			if err := linuxOnly(); err != nil {
				return nil, err
			}
			return wrap(m.FS(ctx, p.Name, p.RootPath, hosting.FSRequest{
				Action: action, Path: p.Path, Paths: p.Paths, To: p.To, Content: p.Content, Create: p.Create,
			}, nil))
		})
	}
	Register(r, "fs.download", func(ctx context.Context, p fsParams) (map[string]any, error) {
		if err := linuxOnly(); err != nil {
			return nil, err
		}
		if len(p.Paths) > 0 || p.To != "" || p.Content != nil {
			return nil, InvalidParams("fs.download yalnızca path alır")
		}
		return wrap(m.Download(ctx, p.Name, p.RootPath, p.Path))
	})
}
