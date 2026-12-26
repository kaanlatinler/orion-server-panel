// Package execx, harici komutları güvenli biçimde çalıştırır.
//
// Kurallar:
//   - Asla shell (sh -c) kullanılmaz; argümanlar ayrı ayrı verilir.
//   - Yalnızca Binaries tablosundaki mutlak yollara izin verilir.
//   - Her çalıştırmanın zaman aşımı ve çıktı boyutu sınırı vardır.
package execx

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"time"
)

// Binaries, agent'ın çalıştırabileceği programların tam listesi.
var Binaries = map[string][]string{
	"systemctl":  {"/usr/bin/systemctl", "/bin/systemctl"},
	"journalctl": {"/usr/bin/journalctl", "/bin/journalctl"},
	"nginx":      {"/usr/sbin/nginx", "/usr/bin/nginx"},
	"certbot":    {"/usr/bin/certbot", "/snap/bin/certbot", "/usr/local/bin/certbot"},
	"git":        {"/usr/bin/git"},
	"tar":        {"/usr/bin/tar", "/bin/tar"},
	"useradd":    {"/usr/sbin/useradd"},
	"usermod":    {"/usr/sbin/usermod"},
	"composer":   {"/usr/local/bin/composer", "/usr/bin/composer"},
	"mysql":      {"/usr/bin/mysql", "/usr/bin/mariadb", "/usr/local/mysql/bin/mysql"},
	"sshd":       {"/usr/sbin/sshd"},
	"visudo":     {"/usr/sbin/visudo"},
	"mysqldump":  {"/usr/bin/mysqldump", "/usr/bin/mariadb-dump", "/usr/local/mysql/bin/mysqldump"},
	"psql":       {"/usr/bin/psql"},
	"pg_dump":    {"/usr/bin/pg_dump"},
}

func init() {
	// php-fpmX.Y ikili dosyaları (yalnızca bu sabit desen).
	for major := 5; major <= 9; major++ {
		for minor := 0; minor <= 9; minor++ {
			v := fmt.Sprintf("%d.%d", major, minor)
			Binaries["php-fpm"+v] = []string{"/usr/sbin/php-fpm" + v}
			Binaries["php"+v] = []string{"/usr/bin/php" + v}
		}
	}
	for minor := 6; minor <= 30; minor++ {
		v := fmt.Sprintf("3.%d", minor)
		Binaries["python"+v] = []string{"/usr/bin/python" + v, "/usr/local/bin/python" + v}
	}
}

const maxOutput = 4 << 20 // 4 MiB

// Result, komut sonucudur.
type Result struct {
	Stdout   string
	Stderr   string
	ExitCode int
}

type limitedBuffer struct {
	buf bytes.Buffer
	max int
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	if room := l.max - l.buf.Len(); room > 0 {
		if len(p) > room {
			l.buf.Write(p[:room])
		} else {
			l.buf.Write(p)
		}
	}
	return len(p), nil
}

// Resolve, mantıksal program adını mevcut mutlak yola çevirir.
func Resolve(name string) (string, error) {
	paths, ok := Binaries[name]
	if !ok {
		return "", fmt.Errorf("izin verilmeyen program: %s", name)
	}
	for _, p := range paths {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p, nil
		}
	}
	return "", fmt.Errorf("program bulunamadı: %s", name)
}

// Run, programı verilen argümanlarla çalıştırır. Sıfır olmayan çıkış kodu hata sayılmaz; Result.ExitCode'a bakılır.
// RunIO, Run gibidir ancak standart girdi verilebilir ve standart çıktı bir yazıcıya aktarılır
// (ör. veritabanı içe/dışa aktarma). stdout nil ise çıktı Result.Stdout'a alınır.
func RunIO(ctx context.Context, timeout time.Duration, stdin io.Reader, stdout io.Writer, name string, args ...string) (Result, error) {
	bin, err := Resolve(name)
	if err != nil {
		return Result{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C.UTF-8", "HOME=/root"}
	cmd.Stdin = stdin
	out := &limitedBuffer{max: maxOutput}
	stderr := &limitedBuffer{max: maxOutput}
	if stdout != nil {
		cmd.Stdout = stdout
	} else {
		cmd.Stdout = out
	}
	cmd.Stderr = stderr
	err = cmd.Run()
	res := Result{Stdout: out.buf.String(), Stderr: stderr.buf.String()}
	var exitErr *exec.ExitError
	switch {
	case err == nil:
	case errors.As(err, &exitErr):
		res.ExitCode = exitErr.ExitCode()
	case ctx.Err() != nil:
		return res, fmt.Errorf("%s zaman aşımına uğradı (%s)", name, timeout)
	default:
		return res, err
	}
	return res, nil
}

func Run(ctx context.Context, timeout time.Duration, name string, args ...string) (Result, error) {
	bin, err := Resolve(name)
	if err != nil {
		return Result{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C.UTF-8", "SYSTEMD_PAGER=", "SYSTEMD_COLORS=0"}
	stdout := &limitedBuffer{max: maxOutput}
	stderr := &limitedBuffer{max: maxOutput}
	cmd.Stdout, cmd.Stderr = stdout, stderr

	err = cmd.Run()
	res := Result{Stdout: stdout.buf.String(), Stderr: stderr.buf.String()}
	var exitErr *exec.ExitError
	switch {
	case err == nil:
	case errors.As(err, &exitErr):
		res.ExitCode = exitErr.ExitCode()
	case ctx.Err() != nil:
		return res, fmt.Errorf("%s zaman aşımına uğradı (%s)", name, timeout)
	default:
		return res, err
	}
	return res, nil
}
