//go:build unix && !darwin && !linux

package platformproc

import "os"

func waitForLeader(*os.Process) bool { return false }
