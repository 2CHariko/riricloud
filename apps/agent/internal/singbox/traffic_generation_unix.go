//go:build !windows

package singbox

import (
	"os"
	"path/filepath"
)

func replaceTrafficGeneration(source, target string) error {
	if err := os.Rename(source, target); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(target))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
