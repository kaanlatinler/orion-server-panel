//go:build !linux

package hosting

import (
	"encoding/json"
	"os"
)

// RunFSHelper yalnızca Linux'ta desteklenir.
func RunFSHelper(args []string) int {
	_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"ok": false, "error": "dosya yöneticisi yalnızca Linux'ta desteklenir"})
	return 1
}
