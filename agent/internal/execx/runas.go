package execx

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// Identity, bir komutun çalıştırılacağı ayrıcalıksız kullanıcıdır.
type Identity struct {
	UID, GID int
}

// RunAsOptions, RunAs parametreleridir.
type RunAsOptions struct {
	// Exe mutlak yol olmalıdır; çağıran taraf izinli olduğunu doğrulamış olmalıdır.
	Exe     string
	Args    []string
	Dir     string
	Env     []string
	As      Identity
	Timeout time.Duration
	Output  io.Writer
	// Stderr verilirse hata çıktısı Output yerine buraya yazılır.
	Stderr io.Writer
	// Stdin, isteğe bağlı standart girdi.
	Stdin io.Reader
	// ExtraFiles, alt sürece 3, 4, ... numaralı dosya tanımlayıcıları olarak verilir.
	ExtraFiles []*os.File
}

// RunAs, programı verilen kullanıcı kimliğiyle, shell kullanmadan çalıştırır.
// Süreç kendi süreç grubunda başlatılır; zaman aşımında tüm grup sonlandırılır.
// Root (UID 0) ile çalıştırma reddedilir.
func RunAs(ctx context.Context, o RunAsOptions) (int, error) {
	if o.As.UID <= 0 || o.As.GID <= 0 {
		return -1, errors.New("komutlar root olarak çalıştırılamaz")
	}
	if !filepath.IsAbs(o.Exe) {
		return -1, fmt.Errorf("program yolu mutlak olmalı: %q", o.Exe)
	}
	if o.Timeout <= 0 {
		o.Timeout = 10 * time.Minute
	}
	ctx, cancel := context.WithTimeout(ctx, o.Timeout)
	defer cancel()

	cmd := exec.Command(o.Exe, o.Args...)
	cmd.Dir = o.Dir
	cmd.Env = o.Env
	if o.Output != nil {
		cmd.Stdout, cmd.Stderr = o.Output, o.Output
	}
	if o.Stderr != nil {
		cmd.Stderr = o.Stderr
	}
	cmd.Stdin = o.Stdin
	cmd.ExtraFiles = o.ExtraFiles
	cmd.SysProcAttr = sysProcAttr(o.As)
	if err := cmd.Start(); err != nil {
		return -1, err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			return exitErr.ExitCode(), nil
		}
		if err != nil {
			return -1, err
		}
		return 0, nil
	case <-ctx.Done():
		killGroup(cmd.Process.Pid)
		<-done
		return -1, fmt.Errorf("komut zaman aşımına uğradı veya iptal edildi (%s)", o.Timeout)
	}
}
