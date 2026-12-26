//go:build !linux

package hosting

func listeningServices() map[int]string { return map[int]string{} }
