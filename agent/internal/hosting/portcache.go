package hosting

import (
	"sync"
	"time"
)

// portOwner, bir yerel portu dinleyen süreçtir: systemd servisi ve çalışma dizini.
type portOwner struct {
	Service string
	Dir     string
}

var portCache struct {
	sync.Mutex
	at   time.Time
	data map[int]portOwner
}

// listeningServicesCached, /proc taramasını birkaç saniyeliğine önbelleğe alır.
func listeningServicesCached() map[int]portOwner {
	portCache.Lock()
	defer portCache.Unlock()
	if portCache.data == nil || time.Since(portCache.at) > 5*time.Second {
		portCache.data, portCache.at = listeningServices(), time.Now()
	}
	return portCache.data
}
