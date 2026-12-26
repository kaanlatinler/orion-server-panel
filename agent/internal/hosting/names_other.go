//go:build !linux

package hosting

import "strconv"

func lookupName(id uint32, _ bool) string { return strconv.FormatUint(uint64(id), 10) }
