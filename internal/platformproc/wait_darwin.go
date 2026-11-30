package platformproc

import (
	"errors"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

func waitForLeader(process *os.Process) bool {
	syscall.ForkLock.RLock()
	queue, err := unix.Kqueue()
	if err == nil {
		unix.CloseOnExec(queue)
	}
	syscall.ForkLock.RUnlock()
	if err != nil {
		return false
	}
	defer unix.Close(queue)
	change := unix.Kevent_t{Ident: uint64(process.Pid), Filter: unix.EVFILT_PROC,
		Flags: unix.EV_ADD | unix.EV_ONESHOT, Fflags: unix.NOTE_EXIT}
	var events [1]unix.Kevent_t
	for {
		n, err := unix.Kevent(queue, []unix.Kevent_t{change}, events[:], nil)
		if errors.Is(err, unix.EINTR) {
			continue
		}
		// The child may already be a zombie when the event is registered.
		if errors.Is(err, unix.ESRCH) {
			return true
		}
		if err != nil || n != 1 {
			return false
		}
		if events[0].Flags&unix.EV_ERROR != 0 {
			return events[0].Data == int64(unix.ESRCH)
		}
		return events[0].Fflags&unix.NOTE_EXIT != 0
	}
}
