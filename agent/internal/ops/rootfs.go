package ops

import (
	"context"

	"orion/agent/internal/hosting"
)

type rootFindParams struct {
	Path  string `json:"path"`
	Query string `json:"query"`
}

type rootUnzipParams struct {
	Path string `json:"path"`
	To   string `json:"to"`
}

type idsParams struct {
	IDs []string `json:"ids"`
}

// RegisterRootFS, tüm sunucuyu kapsayan dosya yöneticisi işlemlerini kaydeder.
func RegisterRootFS(r *Registry, m *hosting.Manager) {
	regL(r, "rootfs.list", func(_ context.Context, p hosting.RootListRequest) (hosting.RootList, error) { return m.RootList(p) })
	regL(r, "rootfs.find", func(ctx context.Context, p rootFindParams) (map[string]any, error) {
		return m.RootFind(ctx, p.Path, p.Query)
	})
	regL(r, "rootfs.read", func(_ context.Context, p hosting.RootRead) (hosting.RootFile, error) { return m.RootRead(p) })
	regL(r, "rootfs.write", m.RootWrite)
	regL(r, "rootfs.mkdir", func(_ context.Context, p pathParams) (hosting.RootResult, error) { return m.RootMkdir(p.Path) })
	regL(r, "rootfs.delete", m.RootDelete)
	regL(r, "rootfs.move", m.RootMove)
	regL(r, "rootfs.copy", m.RootCopy)
	regL(r, "rootfs.chmod", m.RootChmod)
	regL(r, "rootfs.chown", m.RootChown)
	regL(r, "rootfs.zip", m.RootZip)
	regL(r, "rootfs.unzip", func(ctx context.Context, p rootUnzipParams) (hosting.RootResult, error) {
		return m.RootUnzip(ctx, p.Path, p.To)
	})
	regL(r, "rootfs.upload", m.RootUpload)
	regL(r, "rootfs.accounts", func(context.Context, Empty) (hosting.AccountNames, error) { return m.Accounts() })
	regL(r, "trash.list", func(context.Context, Empty) ([]hosting.TrashItem, error) { return m.TrashList() })
	regL(r, "trash.restore", func(_ context.Context, p idParams) (hosting.RootResult, error) { return m.TrashRestore(p.ID) })
	regL(r, "trash.purge", func(_ context.Context, p idsParams) (hosting.RootResult, error) { return m.TrashPurge(p.IDs) })
}
