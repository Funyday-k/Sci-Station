//go:build windows

package workspace

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestWindowsDiffDoesNotRequireExternalDiff(t *testing.T) {
	t.Setenv("PATH", "")
	before := numberedDiffText(60)
	after := strings.ReplaceAll(strings.ReplaceAll(before, "line 005\n", "first change\n"), "line 055\n", "last change\n")
	patch, err := unifiedDiff("file.txt", before, after)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(patch, "@@ -2,7 +2,7 @@") || !strings.Contains(patch, "@@ -52,7 +52,7 @@") {
		t.Fatalf("Windows hunk offsets diverged from -U 3:\n%s", patch)
	}
	if added, removed := ParseLineTotals(patch); added != 2 || removed != 2 {
		t.Fatalf("Windows counts +%d -%d", added, removed)
	}
	applySystemPatch(t, before, after, patch)
	normalized, err := NormalizePatch(patch)
	if err != nil || normalized != patch {
		t.Fatalf("Windows minimal diff was rewritten: %v", err)
	}

	eofBefore := "重复\r\n重复\r\nb\nb\nc"
	eofAfter := "a\nb\n重复\r\na\n重复\r\na\na\nc\n重复\r\na\n重复\r\n重复\r\nb\n"
	eofPatch, err := unifiedDiff("file.txt", eofBefore, eofAfter)
	if err != nil {
		t.Fatal(err)
	}
	if added, removed := ParseLineTotals(eofPatch); added != 10 || removed != 2 {
		t.Fatalf("Windows EOF alignment: +%d -%d\n%s", added, removed, eofPatch)
	}
	if strings.Contains(eofPatch, diffEOFSentinel) {
		t.Fatal("private EOF sentinel leaked")
	}
	applySystemPatch(t, eofBefore, eofAfter, eofPatch)
}

func TestWindowsDiffCancellationStopsSearch(t *testing.T) {
	var before, after strings.Builder
	for i := 0; i < 6000; i++ {
		before.WriteString("a\nb\n")
		after.WriteString("a\nc\n")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := unifiedDiffContext(ctx, "file.txt", before.String(), after.String())
	if time.Since(start) > time.Second {
		t.Fatalf("cancelled Windows diff kept running for %s", time.Since(start))
	}
	if err == nil || err.Error() != "line diff timed out; the project file was not written" {
		t.Fatalf("cancellation error = %v", err)
	}
}
