package singbox

import (
	"context"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"

	"github.com/Nanako660/riricloud/apps/agent/internal/stats"
)

const TrafficSampleHeader = "X-Riri-Traffic-Sample"

type TrafficSample struct {
	Generation       string `json:"generation"`
	Sequence         string `json:"sequence"`
	KernelInstanceID string `json:"kernelInstanceId"`
}

func (s TrafficSample) HeaderValue() string {
	return s.Generation + "." + s.Sequence + "." + s.KernelInstanceID
}

// CollectTraffic 将 gRPC 响应绑定到采集前后均存活的同一个受管进程。
func (m *Manager) CollectTraffic(ctx context.Context, collect func(context.Context, string) ([]stats.Record, error)) ([]stats.Record, *TrafficSample, error) {
	m.trafficMu.Lock()
	defer m.trafficMu.Unlock()
	m.mu.Lock()
	child, generation, instanceID, conf := m.child, m.trafficGeneration, m.kernelInstanceID, m.appliedConf
	m.mu.Unlock()
	if child == nil || generation == 0 {
		return nil, nil, nil
	}
	records, err := collect(ctx, statsAddress(conf))
	if err != nil || len(records) == 0 {
		return nil, nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.child != child || m.kernelInstanceID != instanceID {
		return nil, nil, nil
	}
	if m.trafficSequence == math.MaxInt64 {
		return nil, nil, fmt.Errorf("traffic sequence exhausted")
	}
	m.trafficSequence++
	return records, &TrafficSample{
		Generation:       strconv.FormatInt(generation, 10),
		Sequence:         strconv.FormatInt(m.trafficSequence, 10),
		KernelInstanceID: instanceID,
	}, nil
}

// 在启动内核前写入下一代次。启动失败可以跳过一个值，已用的值不能复用。
func nextTrafficGeneration(path string) (int64, error) {
	var previous int64
	raw, err := os.ReadFile(path)
	if err == nil {
		previous, err = strconv.ParseInt(string(raw), 10, 64)
		if err != nil || previous < 1 || previous == math.MaxInt64 {
			return 0, fmt.Errorf("invalid traffic generation state")
		}
	} else if !os.IsNotExist(err) {
		return 0, err
	}
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".traffic-generation-*")
	if err != nil {
		return 0, err
	}
	defer os.Remove(tmp.Name())
	next := previous + 1
	_, err = tmp.WriteString(strconv.FormatInt(next, 10))
	if err == nil {
		err = tmp.Sync()
	}
	closeErr := tmp.Close()
	if err != nil {
		return 0, err
	}
	if closeErr != nil {
		return 0, closeErr
	}
	if err := replaceTrafficGeneration(tmp.Name(), path); err != nil {
		return 0, err
	}
	return next, nil
}
