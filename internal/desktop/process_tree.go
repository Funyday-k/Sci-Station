package desktop

import "time"

// Process-tree cancellation belongs to internal/platformproc, owned with
// internal/cliedit by another worktree. The agreed function is:
//
//	ConfigureCancel(cmd *exec.Cmd) error
//
// It may set SysProcAttr, Cancel, and WaitDelay. It must not read or replace
// Env, Dir, Path, Args, or the standard streams, so callers keep their own
// credential policy. internal/platformproc is not in this checkout.
// prepareCommandTree, bindCommandTree, stopCommandTree, and
// releaseCommandTree are the temporary local implementation of that contract.
const commandTreeWait = time.Second
