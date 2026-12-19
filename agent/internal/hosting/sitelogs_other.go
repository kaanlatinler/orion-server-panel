//go:build !linux

package hosting

// ReadSiteLog yalnızca Linux'ta desteklenir.
func (m *Manager) ReadSiteLog(name, rootPath string, q SiteLogQuery) (SiteLogResult, error) {
	return SiteLogResult{}, opErr("site logları yalnızca Linux üzerinde desteklenir")
}
