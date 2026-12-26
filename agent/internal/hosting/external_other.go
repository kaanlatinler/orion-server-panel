//go:build !linux

package hosting

func listeningServices() map[int]portOwner { return map[int]portOwner{} }
