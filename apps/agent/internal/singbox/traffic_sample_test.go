package singbox

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/Nanako660/riricloud/apps/agent/internal/stats"
)

func TestTrafficGenerationPersistsAndRejectsCorruption(t *testing.T) {
	path := filepath.Join(t.TempDir(), "traffic-generation")
	for want := int64(1); want <= 2; want++ {
		got, err := nextTrafficGeneration(path)
		if err != nil || got != want {
			t.Fatalf("next generation = %d, %v; want %d", got, err, want)
		}
	}
	if err := os.WriteFile(path, []byte("invalid"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, err := nextTrafficGeneration(path); got != 0 || err == nil {
		t.Fatalf("corrupt state must suspend reporting: got %d, %v", got, err)
	}
}

func TestCollectTrafficDiscardsSnapshotAcrossRestart(t *testing.T) {
	ctx := context.Background()
	m := &Manager{child: &exec.Cmd{}, kernelInstanceID: "FIRST", trafficGeneration: 7}
	data := []stats.Record{{UserID: "fixture", UploadTotal: 10}}
	rows, sample, err := m.CollectTraffic(ctx, func(_ context.Context, addr string) ([]stats.Record, error) {
		if addr != stats.DefaultAddress {
			t.Fatalf("unexpected stats address %s", addr)
		}
		return data, nil
	})
	if err != nil || len(rows) != 1 || sample == nil || sample.HeaderValue() != "7.1.FIRST" {
		t.Fatalf("first sample: %#v, %#v, %v", rows, sample, err)
	}
	rows, sample, err = m.CollectTraffic(ctx, func(context.Context, string) ([]stats.Record, error) {
		m.mu.Lock()
		defer m.mu.Unlock()
		m.child = &exec.Cmd{}
		m.kernelInstanceID, m.trafficGeneration, m.trafficSequence = "SECOND", 8, 0
		return data, nil
	})
	if err != nil || rows != nil || sample != nil {
		t.Fatalf("sample crossed kernel restart: %#v, %#v, %v", rows, sample, err)
	}
	_, sample, err = m.CollectTraffic(ctx, func(context.Context, string) ([]stats.Record, error) {
		return data, nil
	})
	if err != nil || sample == nil || sample.HeaderValue() != "8.1.SECOND" {
		t.Fatalf("new instance sample: %#v, %v", sample, err)
	}
}
