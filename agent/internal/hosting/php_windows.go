package hosting

import "os"

// Windows yalnızca geliştirme amaçlıdır; bu işlemler Linux'ta çalışır.
const syscallNoFollow = 0

func readPid(string) (int, bool) { return 0, false }

func signalReload(int) error { return opErr("Windows'ta desteklenmiyor") }

func statOwner(os.FileInfo) (int, int, bool) { return 0, 0, false }
