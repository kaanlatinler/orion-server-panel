package hosting

import (
	"bufio"
	"bytes"
	"errors"
	"io"
	"regexp"
)

// Dökümler çoğu zaman eski sunucudaki sahiplik bilgilerini taşır: mysqldump DEFINER, pg_dump
// OWNER TO ve GRANT satırları yazar. İçe aktarma yetkileri daraltılmış geçici bir kullanıcıyla
// yapıldığından bu satırlar hata verir. sqlFilter bunları akış sırasında ayıklar; veri satırları
// (INSERT, COPY blokları) ve fonksiyon gövdeleri olduğu gibi geçer.
type sqlFilter struct {
	br      *bufio.Reader
	pending []byte
	pg      bool
	inCopy  bool
	dollar  string // açık dolar tırnağı ($$, $_$ …)
	midLine bool   // tampondan uzun bir satırın devamı okunuyor
	err     error
}

const sqlFilterBuf = 64 << 10

var (
	definerLineRe = regexp.MustCompile(`^(CREATE |ALTER |/\*!\d{5} )`)
	definerRe     = regexp.MustCompile("(?i)DEFINER\\s*=\\s*(`(?:[^`]|``)*`|'[^']*'|[A-Za-z0-9_.-]+)\\s*@\\s*(`(?:[^`]|``)*`|'[^']*'|[A-Za-z0-9_.%-]+)")
	pgSkipRe      = regexp.MustCompile(`^(ALTER [^;]* OWNER TO [^;]+;|(GRANT|REVOKE) [^;]*;|ALTER DEFAULT PRIVILEGES [^;]*;|SET SESSION AUTHORIZATION [^;]*;|COMMENT ON EXTENSION [^;]*;)\s*$`)
	pgCopyRe      = regexp.MustCompile(`^COPY .* FROM stdin;\s*$`)
	pgDollarRe    = regexp.MustCompile(`\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$`)
)

func portableSQL(r io.Reader, engine string) io.Reader {
	return &sqlFilter{br: bufio.NewReaderSize(r, sqlFilterBuf), pg: engine == "postgres"}
}

func (f *sqlFilter) Read(p []byte) (int, error) {
	for len(f.pending) == 0 {
		if f.err != nil {
			return 0, f.err
		}
		line, err := f.br.ReadSlice('\n')
		cont := f.midLine
		f.midLine = errors.Is(err, bufio.ErrBufferFull)
		if err != nil && !f.midLine {
			f.err = err
		}
		if cont {
			f.pending = line
		} else {
			f.pending = f.line(line)
		}
	}
	n := copy(p, f.pending)
	f.pending = f.pending[n:]
	return n, nil
}

func (f *sqlFilter) line(b []byte) []byte {
	if !f.pg {
		if definerLineRe.Match(b) {
			if loc := definerRe.FindIndex(b); loc != nil {
				return append(bytes.Clone(b[:loc[0]]), b[loc[1]:]...)
			}
		}
		return b
	}
	if f.inCopy {
		if bytes.Equal(bytes.TrimRight(b, "\r\n"), []byte(`\.`)) {
			f.inCopy = false
		}
		return b
	}
	if f.dollar == "" {
		if pgSkipRe.Match(b) {
			return nil
		}
		if pgCopyRe.Match(b) {
			f.inCopy = true
			return b
		}
	}
	for _, tag := range pgDollarRe.FindAll(b, -1) {
		switch f.dollar {
		case "":
			f.dollar = string(tag)
		case string(tag):
			f.dollar = ""
		}
	}
	return b
}
