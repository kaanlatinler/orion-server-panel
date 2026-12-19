package hosting

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"
	"sync"
	"time"
)

// JobState, uzun süren bir işlemin durumudur.
type JobState string

const (
	JobRunning   JobState = "running"
	JobSucceeded JobState = "succeeded"
	JobFailed    JobState = "failed"
)

const (
	maxJobLog     = 2 << 20 // 2 MiB
	jobRetention  = 2 * time.Hour
	maxActiveJobs = 4
)

// Job, arka planda çalışan bir işlemdir. Günlüğü bellekte tutulur; API düzenli olarak okur.
type Job struct {
	ID         string
	Kind       string
	Key        string
	mu         sync.Mutex
	state      JobState
	log        strings.Builder
	truncated  bool
	errMsg     string
	result     any
	startedAt  time.Time
	finishedAt time.Time
	cancel     context.CancelFunc
}

// Write, io.Writer: işlem çıktısını günlüğe ekler.
func (j *Job) Write(p []byte) (int, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if room := maxJobLog - j.log.Len(); room > 0 {
		if len(p) > room {
			j.log.Write(p[:room])
			j.truncated = true
		} else {
			j.log.Write(p)
		}
	} else {
		j.truncated = true
	}
	return len(p), nil
}

// Logf, günlüğe zaman damgalı bir satır yazar.
func (j *Job) Logf(format string, a ...any) {
	_, _ = j.Write([]byte(fmt.Sprintf("[%s] %s\n", time.Now().UTC().Format("15:04:05"), fmt.Sprintf(format, a...))))
}

// JobStatus, job.status yanıtıdır.
type JobStatus struct {
	ID         string   `json:"id"`
	Kind       string   `json:"kind"`
	State      JobState `json:"state"`
	Log        string   `json:"log"`
	NextOffset int      `json:"nextOffset"`
	Truncated  bool     `json:"truncated"`
	Error      string   `json:"error,omitempty"`
	Result     any      `json:"result,omitempty"`
	StartedAt  string   `json:"startedAt"`
	FinishedAt string   `json:"finishedAt,omitempty"`
}

// Jobs, işlemleri yürütür. Aynı anahtar (ör. site adı) için aynı anda yalnızca bir işlem çalışabilir.
type Jobs struct {
	mu   sync.Mutex
	jobs map[string]*Job
}

func NewJobs() *Jobs { return &Jobs{jobs: map[string]*Job{}} }

// Start, fn'i arka planda çalıştırır ve işlem kimliğini döndürür.
func (js *Jobs) Start(kind, key string, timeout time.Duration, fn func(ctx context.Context, j *Job) (any, error)) (string, error) {
	js.mu.Lock()
	defer js.mu.Unlock()
	js.gcLocked()
	active := 0
	for _, j := range js.jobs {
		j.mu.Lock()
		running := j.state == JobRunning
		j.mu.Unlock()
		if running {
			active++
			if j.Key == key {
				return "", opErr("bu site için zaten devam eden bir işlem var (%s)", j.Kind)
			}
		}
	}
	if active >= maxActiveJobs {
		return "", opErr("aynı anda en fazla %d işlem çalışabilir; lütfen bekleyin", maxActiveJobs)
	}
	buf := make([]byte, 12)
	_, _ = rand.Read(buf)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	j := &Job{ID: hex.EncodeToString(buf), Kind: kind, Key: key, state: JobRunning, startedAt: time.Now().UTC(), cancel: cancel}
	js.jobs[j.ID] = j
	go func() {
		defer cancel()
		var (
			res any
			err error
		)
		func() {
			defer func() {
				if r := recover(); r != nil {
					err = fmt.Errorf("beklenmeyen hata: %v", r)
				}
			}()
			res, err = fn(ctx, j)
		}()
		j.mu.Lock()
		defer j.mu.Unlock()
		j.finishedAt = time.Now().UTC()
		j.result = res
		if err != nil {
			j.state = JobFailed
			j.errMsg = err.Error()
			if ctx.Err() == context.DeadlineExceeded {
				j.errMsg = fmt.Sprintf("işlem zaman aşımına uğradı (%s): %v", timeout, err)
			}
		} else {
			j.state = JobSucceeded
		}
	}()
	return j.ID, nil
}

// Status, işlem durumunu ve offset'ten itibaren günlüğü döndürür.
func (js *Jobs) Status(id string, offset int) (JobStatus, error) {
	js.mu.Lock()
	j, ok := js.jobs[id]
	js.mu.Unlock()
	if !ok {
		return JobStatus{}, opErr("işlem bulunamadı (agent yeniden başlatılmış olabilir): %s", id)
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	log := j.log.String()
	if offset < 0 || offset > len(log) {
		offset = len(log)
	}
	st := JobStatus{
		ID: j.ID, Kind: j.Kind, State: j.state, Log: log[offset:], NextOffset: len(log), Truncated: j.truncated,
		Error: j.errMsg, Result: j.result, StartedAt: j.startedAt.Format(time.RFC3339),
	}
	if !j.finishedAt.IsZero() {
		st.FinishedAt = j.finishedAt.Format(time.RFC3339)
	}
	return st, nil
}

// Cancel, çalışan işlemi iptal eder.
func (js *Jobs) Cancel(id string) error {
	js.mu.Lock()
	j, ok := js.jobs[id]
	js.mu.Unlock()
	if !ok {
		return opErr("işlem bulunamadı: %s", id)
	}
	j.Logf("İşlem kullanıcı tarafından iptal edildi.")
	j.cancel()
	return nil
}

func (js *Jobs) gcLocked() {
	now := time.Now()
	for id, j := range js.jobs {
		j.mu.Lock()
		old := j.state != JobRunning && now.Sub(j.finishedAt) > jobRetention
		j.mu.Unlock()
		if old {
			delete(js.jobs, id)
		}
	}
}
