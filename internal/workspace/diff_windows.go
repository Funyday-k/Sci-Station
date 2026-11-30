//go:build windows

package workspace

import (
	"context"
	"errors"
	"os"
)

func runMinimalDiff(ctx context.Context, dir, path, oldFile, newFile string) (string, error) {
	// Windows does not ship /usr/bin/diff. Compute the same minimal -U 3 diff
	// in-process, with no Git or diffutils install. Cancellation stops the
	// search; no child is started, so none can outlive the call the way a
	// Unix diff process group could.
	if err := ctx.Err(); err != nil {
		return "", err
	}
	before, err := os.ReadFile(oldFile)
	if err != nil {
		return "", errors.New("the system line diff is unavailable or failed; the project file was not written")
	}
	after, err := os.ReadFile(newFile)
	if err != nil {
		return "", errors.New("the system line diff is unavailable or failed; the project file was not written")
	}
	raw, err := renderMinimalUnifiedDiff(ctx, path, string(before), string(after))
	if errors.Is(err, errMinimalDiffOverflow) {
		return "", err
	}
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", errors.New("the system line diff is unavailable or failed; the project file was not written")
	}
	if len(raw) > maxDiffBytes {
		return "", errMinimalDiffOverflow
	}
	return raw, nil
}
