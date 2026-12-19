package metrics

import "testing"

func TestRingOrderAndWrap(t *testing.T) {
	r := NewRing(3)
	if _, ok := r.Latest(); ok {
		t.Fatal("boş ring Latest döndürmemeli")
	}
	for i := int64(1); i <= 5; i++ {
		r.Push(Sample{TS: i})
	}
	got := r.Since(0)
	if len(got) != 3 || got[0].TS != 3 || got[2].TS != 5 {
		t.Fatalf("beklenen [3 4 5], alınan %+v", got)
	}
	if s, _ := r.Latest(); s.TS != 5 {
		t.Fatalf("Latest 5 olmalı, %d", s.TS)
	}
	if got := r.Since(4); len(got) != 1 || got[0].TS != 5 {
		t.Fatalf("Since(4) yanlış: %+v", got)
	}
}
