package ops

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

type echoParams struct {
	Name string `json:"name"`
}

func (p *echoParams) Validate() error {
	if p.Name == "" {
		return InvalidParams("name gerekli")
	}
	return nil
}

func newTestRegistry() *Registry {
	r := NewRegistry()
	Register(r, "echo", func(_ context.Context, p echoParams) (string, error) { return p.Name, nil })
	return r
}

func code(err error) string {
	var oe *Error
	if errors.As(err, &oe) {
		return oe.Code
	}
	return ""
}

func TestUnknownOpRejected(t *testing.T) {
	_, err := newTestRegistry().Call(context.Background(), "shell.exec", json.RawMessage(`{"cmd":"rm -rf /"}`))
	if code(err) != "UNKNOWN_OP" {
		t.Fatalf("beklenen UNKNOWN_OP, alınan %v", err)
	}
}

func TestUnknownFieldsRejected(t *testing.T) {
	_, err := newTestRegistry().Call(context.Background(), "echo", json.RawMessage(`{"name":"a","extra":"; rm -rf /"}`))
	if code(err) != "INVALID_PARAMS" {
		t.Fatalf("bilinmeyen alan reddedilmeliydi: %v", err)
	}
}

func TestTrailingDataRejected(t *testing.T) {
	_, err := newTestRegistry().Call(context.Background(), "echo", json.RawMessage(`{"name":"a"}{"name":"b"}`))
	if code(err) != "INVALID_PARAMS" {
		t.Fatalf("fazladan veri reddedilmeliydi: %v", err)
	}
}

func TestValidatorRuns(t *testing.T) {
	_, err := newTestRegistry().Call(context.Background(), "echo", nil)
	if code(err) != "INVALID_PARAMS" {
		t.Fatalf("doğrulama çalışmalıydı: %v", err)
	}
	out, err := newTestRegistry().Call(context.Background(), "echo", json.RawMessage(`{"name":"orion"}`))
	if err != nil || out != "orion" {
		t.Fatalf("beklenmeyen sonuç %v %v", out, err)
	}
}

func TestProcessesParamsValidation(t *testing.T) {
	cases := []struct {
		p  ProcessesParams
		ok bool
	}{
		{ProcessesParams{}, true},
		{ProcessesParams{SortBy: "memory", Limit: 10}, true},
		{ProcessesParams{SortBy: "pid"}, false},
		{ProcessesParams{Limit: 10000}, false},
	}
	for _, c := range cases {
		if err := c.p.Validate(); (err == nil) != c.ok {
			t.Errorf("%+v: beklenen ok=%v, hata=%v", c.p, c.ok, err)
		}
	}
}

func TestRebootParamsValidation(t *testing.T) {
	if (&RebootParams{DelaySeconds: -1}).Validate() == nil || (&RebootParams{DelaySeconds: 301}).Validate() == nil {
		t.Fatal("geçersiz gecikme kabul edildi")
	}
}

func TestParseShowOutput(t *testing.T) {
	out := "Id=nginx.service\nDescription=A high performance web server\nLoadState=loaded\nActiveState=active\nSubState=running\nUnitFileState=enabled\nMainPID=812\nMemoryCurrent=10485760\nActiveEnterTimestamp=Sat 2026-12-19 10:00:00 UTC\n\n" +
		"Id=docker.service\nDescription=docker.service\nLoadState=not-found\nActiveState=inactive\nSubState=dead\nUnitFileState=\nMainPID=0\nMemoryCurrent=[not set]\nActiveEnterTimestamp=\n"
	list := ParseShowOutput(out)
	if len(list) != 2 {
		t.Fatalf("2 servis bekleniyordu, %d", len(list))
	}
	if list[0].Name != "nginx" || !list[0].Installed || list[0].MainPID != 812 || list[0].MemoryBytes != 10485760 {
		t.Errorf("nginx yanlış ayrıştırıldı: %+v", list[0])
	}
	if list[1].Installed || list[1].MemoryBytes != 0 {
		t.Errorf("docker kurulu görünmemeli: %+v", list[1])
	}
}
