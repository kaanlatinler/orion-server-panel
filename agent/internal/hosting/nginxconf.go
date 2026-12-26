package hosting

// Nginx yapılandırma ayrıştırıcısı. Konum (offset) bilgisini korur; böylece mevcut bir
// dosyada yalnızca ilgili direktif değiştirilir, dosyanın geri kalanı (yorumlar, girintiler,
// elle yazılmış ayarlar) olduğu gibi kalır.

import (
	"fmt"
	"strings"
)

// ngxDirective, tek bir direktif veya bloktur.
type ngxDirective struct {
	Name string
	Args []string
	// Start..End: direktifin tamamı (sondaki ";" veya "}" dahil).
	Start, End int
	// ArgsStart..ArgsEnd: argümanların kaynak metindeki aralığı.
	ArgsStart, ArgsEnd int
	// Blok ise gövdenin aralığı (süslü parantezler hariç); değilse -1.
	BodyStart, BodyEnd int
	Block              []*ngxDirective
}

func (d *ngxDirective) isBlock() bool { return d.BodyStart >= 0 }

// find, blok içindeki (yalnızca ilk düzey) verilen addaki direktifleri döndürür.
func (d *ngxDirective) find(name string) []*ngxDirective {
	var out []*ngxDirective
	for _, c := range d.Block {
		if c.Name == name {
			out = append(out, c)
		}
	}
	return out
}

const maxNginxDepth = 32

type ngxParser struct {
	src string
	pos int
}

type ngxToken struct {
	// kind: 'w' sözcük, ';', '{', '}' veya 0 (dosya sonu).
	kind       byte
	text       string
	start, end int
}

func parseNginx(src string) ([]*ngxDirective, error) {
	p := &ngxParser{src: src}
	list, closed, err := p.block(0)
	if err != nil {
		return nil, err
	}
	if closed {
		return nil, p.errAt(p.pos, `beklenmeyen "}"`)
	}
	return list, nil
}

func (p *ngxParser) errAt(pos int, format string, a ...any) error {
	if pos > len(p.src) {
		pos = len(p.src)
	}
	return fmt.Errorf("satır %d: %s", 1+strings.Count(p.src[:pos], "\n"), fmt.Sprintf(format, a...))
}

// block, "}" veya dosya sonuna kadar direktifleri okur; closed, "}" ile bittiğini belirtir.
func (p *ngxParser) block(depth int) (list []*ngxDirective, closed bool, err error) {
	if depth > maxNginxDepth {
		return nil, false, p.errAt(p.pos, "bloklar çok derin")
	}
	for {
		t, err := p.next()
		if err != nil {
			return nil, false, err
		}
		switch t.kind {
		case 0:
			return list, false, nil
		case '}':
			return list, true, nil
		case ';':
			return nil, false, p.errAt(t.start, `beklenmeyen ";"`)
		case '{':
			return nil, false, p.errAt(t.start, `beklenmeyen "{"`)
		}
		d := &ngxDirective{Name: t.text, Start: t.start, ArgsStart: t.end, ArgsEnd: t.end, BodyStart: -1, BodyEnd: -1}
		for {
			a, err := p.next()
			if err != nil {
				return nil, false, err
			}
			if a.kind == 'w' {
				if len(d.Args) == 0 {
					d.ArgsStart = a.start
				}
				d.Args = append(d.Args, a.text)
				d.ArgsEnd = a.end
				continue
			}
			if a.kind == ';' {
				d.End = a.end
				break
			}
			if a.kind == '{' {
				d.BodyStart = a.end
				if strings.HasSuffix(d.Name, "_by_lua_block") {
					if err := p.skipRaw(); err != nil {
						return nil, false, err
					}
				} else {
					body, closed, err := p.block(depth + 1)
					if err != nil {
						return nil, false, err
					}
					if !closed {
						return nil, false, p.errAt(d.Start, `"%s" bloğu kapatılmamış`, d.Name)
					}
					d.Block = body
				}
				d.BodyEnd = p.pos - 1
				d.End = p.pos
				break
			}
			return nil, false, p.errAt(d.Start, `"%s" direktifi ";" ile bitmiyor`, d.Name)
		}
		list = append(list, d)
	}
}

// skipRaw, Lua gövdesini parantez dengesiyle atlar.
func (p *ngxParser) skipRaw() error {
	start, depth := p.pos, 1
	for ; p.pos < len(p.src); p.pos++ {
		switch p.src[p.pos] {
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				p.pos++
				return nil
			}
		}
	}
	return p.errAt(start, "Lua bloğu kapatılmamış")
}

func isNgxSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\r' || c == '\n' }

func (p *ngxParser) next() (ngxToken, error) {
	s := p.src
	for p.pos < len(s) {
		if isNgxSpace(s[p.pos]) {
			p.pos++
			continue
		}
		if s[p.pos] == '#' {
			for p.pos < len(s) && s[p.pos] != '\n' {
				p.pos++
			}
			continue
		}
		break
	}
	if p.pos >= len(s) {
		return ngxToken{start: p.pos, end: p.pos}, nil
	}
	start := p.pos
	c := s[p.pos]
	if c == ';' || c == '{' || c == '}' {
		p.pos++
		return ngxToken{kind: c, start: start, end: p.pos}, nil
	}
	if c == '"' || c == '\'' {
		var b strings.Builder
		for p.pos++; p.pos < len(s); p.pos++ {
			if s[p.pos] == '\\' && p.pos+1 < len(s) {
				if n := s[p.pos+1]; n != '"' && n != '\'' && n != '\\' {
					b.WriteByte('\\')
				}
				p.pos++
				b.WriteByte(s[p.pos])
				continue
			}
			if s[p.pos] == c {
				p.pos++
				return ngxToken{kind: 'w', text: b.String(), start: start, end: p.pos}, nil
			}
			b.WriteByte(s[p.pos])
		}
		return ngxToken{}, p.errAt(start, "tırnak kapatılmamış")
	}
	for p.pos < len(s) {
		c = s[p.pos]
		if c == '\\' && p.pos+1 < len(s) {
			p.pos += 2
			continue
		}
		if c == '$' && p.pos+1 < len(s) && s[p.pos+1] == '{' { // ${değişken}
			if i := strings.IndexByte(s[p.pos:], '}'); i > 0 {
				p.pos += i + 1
				continue
			}
		}
		if isNgxSpace(c) || c == ';' || c == '{' {
			break
		}
		p.pos++
	}
	return ngxToken{kind: 'w', text: s[start:p.pos], start: start, end: p.pos}, nil
}

// ngxEdit, kaynak metinde [Start,End) aralığını Text ile değiştirir.
type ngxEdit struct {
	Start, End int
	Text       string
}

// applyEdits, düzenlemeleri sondan başa uygular (konumlar kaymaz). Aralıklar çakışmamalıdır.
func applyEdits(src string, edits []ngxEdit) string {
	sorted := append([]ngxEdit(nil), edits...)
	for i := 1; i < len(sorted); i++ {
		for j := i; j > 0 && sorted[j-1].Start < sorted[j].Start; j-- {
			sorted[j-1], sorted[j] = sorted[j], sorted[j-1]
		}
	}
	for _, e := range sorted {
		src = src[:e.Start] + e.Text + src[e.End:]
	}
	return src
}

// ngxQuote, değeri gerekirse tırnak içine alır.
func ngxQuote(v string) string {
	if v != "" && !strings.ContainsAny(v, " \t\r\n;{}\"'\\#") {
		return v
	}
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(v) + `"`
}

// lineIndent, konumun bulunduğu satırın girintisini döndürür.
func lineIndent(src string, pos int) string {
	i := strings.LastIndexByte(src[:pos], '\n') + 1
	j := i
	for j < len(src) && (src[j] == ' ' || src[j] == '\t') {
		j++
	}
	return src[i:j]
}
