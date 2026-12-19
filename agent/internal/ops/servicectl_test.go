package ops

import (
	"context"
	"strings"
	"testing"

	"orion/agent/internal/config"
)

func TestParseJournalFilters(t *testing.T) {
	out := `{"__CURSOR":"s=1;i=1","__REALTIME_TIMESTAMP":"1766145600000000","PRIORITY":"6","MESSAGE":"started ok"}
{"__CURSOR":"s=1;i=2","__REALTIME_TIMESTAMP":"1766145601000000","PRIORITY":"3","MESSAGE":"Connection REFUSED"}
{"__CURSOR":"s=1;i=3","__REALTIME_TIMESTAMP":"1766145602000000","PRIORITY":"4","MESSAGE":[104,105]}
`
	r := ParseJournal(out, JournalParams{Lines: 10})
	if len(r.Lines) != 3 || r.Cursor != "s=1;i=3" || r.Lines[2].Text != "hi" || r.Lines[1].Level != "error" {
		t.Fatalf("beklenmeyen: %+v", r)
	}
	r = ParseJournal(out, JournalParams{Lines: 10, Grep: "refused"})
	if len(r.Lines) != 1 || r.Cursor != "s=1;i=3" {
		t.Fatalf("grep: %+v", r)
	}
	r = ParseJournal(out, JournalParams{Lines: 10, MinLevel: "warn"})
	if len(r.Lines) != 2 {
		t.Fatalf("seviye: %+v", r)
	}
	r = ParseJournal(out, JournalParams{Lines: 1})
	if len(r.Lines) != 1 || !r.Truncated || r.Lines[0].Text != "hi" {
		t.Fatalf("limit: %+v", r)
	}
}

func TestServiceActionGuards(t *testing.T) {
	cfg := config.Default()
	r := NewRegistry()
	RegisterServiceControl(r, &Deps{Config: &cfg})
	call := func(params string) error {
		_, err := r.Call(context.Background(), "service.action", []byte(params))
		return err
	}
	if err := call(`{"name":"nginx","action":"stop"}`); err == nil || !strings.Contains(err.Error(), "durdurulamaz") {
		t.Fatalf("kritik servis durdurulabildi: %v", err)
	}
	if err := call(`{"name":"cron","action":"restart"}`); err == nil || !strings.Contains(err.Error(), "yönetilemez") {
		t.Fatalf("listede olmayan servis: %v", err)
	}
	if err := call(`{"name":"nginx; reboot","action":"restart"}`); err == nil {
		t.Fatal("geçersiz ad kabul edildi")
	}
	if err := call(`{"name":"nginx","action":"mask"}`); err == nil || !strings.Contains(err.Error(), "geçersiz işlem") {
		t.Fatalf("geçersiz işlem: %v", err)
	}
	if _, err := r.Call(context.Background(), "service.logs", []byte(`{"name":"nginx","cursor":"x y"}`)); err == nil {
		t.Fatal("geçersiz cursor kabul edildi")
	}
}
