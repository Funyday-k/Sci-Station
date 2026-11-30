//go:build windows

package platformproc

import (
	"errors"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

type platform struct{}

type procState struct {
	created windows.Filetime
	job     windows.Handle
	bound   bool
	cancel  bool
	done    bool
}

var (
	mu     sync.Mutex
	states = map[*exec.Cmd]*procState{}
)

func (platform) Configure(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_NEW_PROCESS_GROUP
	prepare(cmd)
	mu.Lock()
	if states[cmd] == nil {
		states[cmd] = &procState{}
	}
	mu.Unlock()
	cmd.Cancel = func() error { return platform{}.Cancel(cmd) }
}

func (platform) Bind(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return ErrNotOwned
	}
	mu.Lock()
	st := states[cmd]
	if st == nil || st.done {
		mu.Unlock()
		return ErrNotOwned
	}
	early := st.cancel
	mu.Unlock()
	if early {
		_ = cmd.Process.Kill()
		return ErrNotOwned
	}
	job, err := createJob()
	if err != nil {
		_ = cmd.Process.Kill()
		return err
	}
	created, err := assignJob(cmd, job)
	if err != nil {
		_ = windows.CloseHandle(job)
		_ = cmd.Process.Kill()
		return err
	}
	mu.Lock()
	defer mu.Unlock()
	st = states[cmd]
	if st == nil || st.done {
		terminateJob(job)
		return ErrNotOwned
	}
	st.created = created
	st.job = job
	st.bound = true
	if st.cancel {
		terminateJob(job)
		st.job = 0
		st.bound = false
		st.done = true
		return ErrNotOwned
	}
	return nil
}

func (platform) Owned(cmd *exec.Cmd) bool {
	if cmd == nil || cmd.Process == nil {
		return false
	}
	mu.Lock()
	st := states[cmd]
	if st == nil || !st.bound || st.done || st.job == 0 {
		mu.Unlock()
		return false
	}
	job, created := st.job, st.created
	mu.Unlock()
	return sameProcess(cmd, created) && leaderInJob(job, uint32(cmd.Process.Pid))
}

func (platform) Cancel(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return ErrNotOwned
	}
	mu.Lock()
	st := states[cmd]
	if st == nil || st.done {
		mu.Unlock()
		return ErrNotOwned
	}
	if !st.bound || st.job == 0 {
		st.cancel = true
		mu.Unlock()
		// The Go process handle, not a PID lookup, so a reused PID is not signaled.
		return cmd.Process.Kill()
	}
	job, created := st.job, st.created
	mu.Unlock()
	if !jobStillOwned(cmd, job, created) {
		return ErrNotOwned
	}
	mu.Lock()
	defer mu.Unlock()
	if st.done || st.job == 0 {
		return os.ErrProcessDone
	}
	err := windows.TerminateJobObject(st.job, 1)
	_ = windows.CloseHandle(st.job)
	st.job = 0
	st.bound = false
	st.done = true
	if err != nil {
		return err
	}
	return nil
}

func release(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	mu.Lock()
	defer mu.Unlock()
	st := states[cmd]
	if st == nil {
		return
	}
	if st.job != 0 {
		_ = windows.CloseHandle(st.job)
		st.job = 0
	}
	st.bound = false
	st.done = true
}

func createJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	_, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)))
	if err != nil {
		_ = windows.CloseHandle(job)
		return 0, err
	}
	return job, nil
}

func assignJob(cmd *exec.Cmd, job windows.Handle) (windows.Filetime, error) {
	var created windows.Filetime
	var opErr error
	err := cmd.Process.WithHandle(func(handle uintptr) {
		h := windows.Handle(handle)
		var exit, kernel, user windows.Filetime
		if opErr = windows.GetProcessTimes(h, &created, &exit, &kernel, &user); opErr != nil {
			return
		}
		opErr = windows.AssignProcessToJobObject(job, h)
	})
	if err != nil {
		return windows.Filetime{}, err
	}
	if opErr != nil {
		return windows.Filetime{}, opErr
	}
	return created, nil
}

func sameProcess(cmd *exec.Cmd, created windows.Filetime) bool {
	ok := false
	err := cmd.Process.WithHandle(func(handle uintptr) {
		var got, exit, kernel, user windows.Filetime
		if windows.GetProcessTimes(windows.Handle(handle), &got, &exit, &kernel, &user) == nil && got == created {
			ok = true
		}
	})
	return err == nil && ok
}

func jobStillOwned(cmd *exec.Cmd, job windows.Handle, created windows.Filetime) bool {
	pids, complete := jobProcessIDs(job)
	same := sameProcess(cmd, created)
	if !complete {
		// Without a full membership list, only the original process handle is proof.
		return same
	}
	pid := uint32(cmd.Process.Pid)
	for _, id := range pids {
		if id != pid {
			continue
		}
		// A reused PID that is already inside the job is not the process we assigned.
		return same
	}
	// The current PID is not a member. Terminating the job cannot signal it.
	// Descendants assigned through our original process handle remain members.
	return true
}

func leaderInJob(job windows.Handle, pid uint32) bool {
	pids, complete := jobProcessIDs(job)
	if !complete {
		return false
	}
	for _, id := range pids {
		if id == pid {
			return true
		}
	}
	return false
}

type jobIDList struct {
	NumberOfAssignedProcesses uint32
	NumberOfProcessIdsInList  uint32
	ProcessIdList             [64]uintptr
}

func jobProcessIDs(job windows.Handle) ([]uint32, bool) {
	var list jobIDList
	err := windows.QueryInformationJobObject(job, windows.JobObjectBasicProcessIdList, uintptr(unsafe.Pointer(&list)), uint32(unsafe.Sizeof(list)), nil)
	if err != nil && !errors.Is(err, windows.ERROR_MORE_DATA) {
		return nil, false
	}
	if list.NumberOfAssignedProcesses > list.NumberOfProcessIdsInList || list.NumberOfProcessIdsInList > uint32(len(list.ProcessIdList)) {
		return nil, false
	}
	out := make([]uint32, 0, list.NumberOfProcessIdsInList)
	for i := uint32(0); i < list.NumberOfProcessIdsInList; i++ {
		out = append(out, uint32(list.ProcessIdList[i]))
	}
	return out, true
}

func terminateJob(job windows.Handle) {
	if job == 0 {
		return
	}
	_ = windows.TerminateJobObject(job, 1)
	_ = windows.CloseHandle(job)
}
