// Package ops, agent'ın gerçekleştirebileceği işlemlerin kaydıdır (allowlist).
// Kayıtlı olmayan hiçbir işlem çalıştırılamaz.
package ops

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
)

// Error, istemciye dönen yapılandırılmış hatadır.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

// Hata yardımcıları.
func InvalidParams(format string, a ...any) *Error {
	return &Error{Code: "INVALID_PARAMS", Message: fmt.Sprintf(format, a...)}
}
func NotFound(format string, a ...any) *Error {
	return &Error{Code: "NOT_FOUND", Message: fmt.Sprintf(format, a...)}
}
func Unsupported(format string, a ...any) *Error {
	return &Error{Code: "UNSUPPORTED", Message: fmt.Sprintf(format, a...)}
}
func Failed(format string, a ...any) *Error {
	return &Error{Code: "OPERATION_FAILED", Message: fmt.Sprintf(format, a...)}
}

// Validator, parametre struct'larının uygulayabileceği ek doğrulama arayüzüdür.
type Validator interface{ Validate() error }

type handler func(ctx context.Context, raw json.RawMessage) (any, error)

// Registry, işlem adı → işleyici eşlemesi.
type Registry struct{ handlers map[string]handler }

func NewRegistry() *Registry { return &Registry{handlers: map[string]handler{}} }

// Register, P tipinde katı biçimde decode edilen parametrelerle bir işlem kaydeder.
func Register[P any, R any](r *Registry, name string, fn func(ctx context.Context, p P) (R, error)) {
	if _, dup := r.handlers[name]; dup {
		panic("ops: işlem iki kez kaydedildi: " + name)
	}
	r.handlers[name] = func(ctx context.Context, raw json.RawMessage) (any, error) {
		var p P
		if err := DecodeStrict(raw, &p); err != nil {
			return nil, err
		}
		if v, ok := any(&p).(Validator); ok {
			if err := v.Validate(); err != nil {
				var oe *Error
				if errors.As(err, &oe) {
					return nil, oe
				}
				return nil, InvalidParams("%s", err.Error())
			}
		}
		return fn(ctx, p)
	}
}

// DecodeStrict, bilinmeyen alanları ve fazladan veriyi reddeder.
func DecodeStrict(raw json.RawMessage, dst any) error {
	if len(bytes.TrimSpace(raw)) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		raw = json.RawMessage("{}")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return InvalidParams("geçersiz parametreler: %v", err)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return InvalidParams("parametrelerden sonra beklenmeyen veri")
	}
	return nil
}

// Call, işlemi adına göre çalıştırır.
func (r *Registry) Call(ctx context.Context, name string, params json.RawMessage) (any, error) {
	h, ok := r.handlers[name]
	if !ok {
		return nil, &Error{Code: "UNKNOWN_OP", Message: "tanımsız işlem: " + name}
	}
	return h(ctx, params)
}

// Names, kayıtlı işlem adlarını sıralı döndürür.
func (r *Registry) Names() []string {
	out := make([]string, 0, len(r.handlers))
	for k := range r.handlers {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// Empty, parametresiz işlemler içindir.
type Empty struct{}
