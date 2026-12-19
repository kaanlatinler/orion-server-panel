package server

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"orion/agent/internal/config"
	"orion/agent/internal/ops"
)

const token = "0123456789abcdef0123456789abcdef"

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	cfg := config.Default()
	cfg.Token = token
	cfg.Dev = true
	reg := ops.NewRegistry()
	ops.Register(reg, "ping", func(context.Context, ops.Empty) (string, error) { return "pong", nil })
	s, err := New(&cfg, reg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	return httptest.NewServer(s.Handler())
}

func call(t *testing.T, url, auth, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodPost, url+"/v1/call", strings.NewReader(body))
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

func TestRejectsMissingOrWrongToken(t *testing.T) {
	ts := newTestServer(t)
	defer ts.Close()
	if code, _ := call(t, ts.URL, "", `{"op":"ping"}`); code != http.StatusUnauthorized {
		t.Fatalf("token yokken 401 beklenirdi, %d", code)
	}
	if code, _ := call(t, ts.URL, "Bearer wrong", `{"op":"ping"}`); code != http.StatusUnauthorized {
		t.Fatalf("yanlış token ile 401 beklenirdi, %d", code)
	}
}

func TestCallsRegisteredOp(t *testing.T) {
	ts := newTestServer(t)
	defer ts.Close()
	code, out := call(t, ts.URL, "Bearer "+token, `{"op":"ping","params":{}}`)
	if code != http.StatusOK || out["data"] != "pong" {
		t.Fatalf("ping başarısız: %d %v", code, out)
	}
}

func TestUnknownOpAndBadBody(t *testing.T) {
	ts := newTestServer(t)
	defer ts.Close()
	if code, _ := call(t, ts.URL, "Bearer "+token, `{"op":"exec","params":{"cmd":"id"}}`); code != http.StatusNotFound {
		t.Fatalf("tanımsız işlem 404 olmalı, %d", code)
	}
	if code, _ := call(t, ts.URL, "Bearer "+token, `{"op":"ping","cmd":"id"}`); code != http.StatusBadRequest {
		t.Fatalf("bilinmeyen alan 400 olmalı, %d", code)
	}
	if code, _ := call(t, ts.URL, "Bearer "+token, `not json`); code != http.StatusBadRequest {
		t.Fatalf("geçersiz JSON 400 olmalı, %d", code)
	}
}
