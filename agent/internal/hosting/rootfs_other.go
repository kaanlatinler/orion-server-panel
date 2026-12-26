//go:build !linux

package hosting

import (
	"context"
	"net/http"
)

var errRootFS = opErr("sunucu dosya yöneticisi yalnızca Linux'ta desteklenir")

func (m *Manager) RootList(RootListRequest) (RootList, error) { return RootList{}, errRootFS }
func (m *Manager) RootFind(context.Context, string, string) (map[string]any, error) {
	return nil, errRootFS
}
func (m *Manager) RootRead(RootRead) (RootFile, error) { return RootFile{}, errRootFS }
func (m *Manager) RootWrite(context.Context, RootWrite) (RootResult, error) {
	return RootResult{}, errRootFS
}
func (m *Manager) RootMkdir(string) (RootResult, error) { return RootResult{}, errRootFS }
func (m *Manager) RootDelete(context.Context, RootPaths) (RootResult, error) {
	return RootResult{}, errRootFS
}
func (m *Manager) RootMove(context.Context, RootPaths) (RootResult, error) {
	return RootResult{}, errRootFS
}
func (m *Manager) RootCopy(context.Context, RootPaths) (RootResult, error) {
	return RootResult{}, errRootFS
}
func (m *Manager) RootChmod(context.Context, RootPaths) (RootResult, error) {
	return RootResult{}, errRootFS
}
func (m *Manager) RootChown(context.Context, RootPaths) (RootResult, error) {
	return RootResult{}, errRootFS
}
func (m *Manager) RootZip(context.Context, RootPaths) (RootResult, error) {
	return RootResult{}, errRootFS
}
func (m *Manager) RootUnzip(context.Context, string, string) (RootResult, error) {
	return RootResult{}, errRootFS
}
func (m *Manager) RootUpload(context.Context, RootUpload) (RootResult, error) {
	return RootResult{}, errRootFS
}
func (m *Manager) Accounts() (AccountNames, error)         { return AccountNames{}, errRootFS }
func (m *Manager) TrashList() ([]TrashItem, error)         { return nil, errRootFS }
func (m *Manager) TrashRestore(string) (RootResult, error) { return RootResult{}, errRootFS }
func (m *Manager) TrashPurge([]string) (RootResult, error) { return RootResult{}, errRootFS }
func (m *Manager) ServeRootDownload(http.ResponseWriter, *http.Request, []string) error {
	return errRootFS
}
