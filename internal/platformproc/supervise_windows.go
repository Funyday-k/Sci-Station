package platformproc

import (
	"os"
	"os/exec"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

type platformTree struct {
	job windows.Handle
}

func configure(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_SUSPENDED | windows.CREATE_NO_WINDOW
}

func (tree *platformTree) attach(process *os.Process) error {
	job, err := createJob()
	if err != nil {
		return err
	}
	tree.job = job

	var attachErr error
	err = process.WithHandle(func(handle uintptr) {
		leader := windows.Handle(handle)
		attachErr = windows.AssignProcessToJobObject(job, leader)
		if attachErr == nil {
			// A running process could create a child before job assignment.
			attachErr = resumePrimaryThread(leader, uint32(process.Pid))
		}
	})
	if err != nil {
		return err
	}
	return attachErr
}

func (tree *platformTree) owns(*os.Process) bool { return tree.job != 0 }

func (tree *platformTree) stop(process *os.Process, _ bool) error {
	if tree.job == 0 {
		return process.Kill()
	}
	return windows.TerminateJobObject(tree.job, 1)
}

func (tree *platformTree) close() {
	if tree.job != 0 {
		_ = windows.CloseHandle(tree.job)
		tree.job = 0
	}
}

func waitForLeader(process *os.Process) bool {
	exited := false
	err := process.WithHandle(func(handle uintptr) {
		result, err := windows.WaitForSingleObject(windows.Handle(handle), windows.INFINITE)
		exited = err == nil && result == windows.WAIT_OBJECT_0
	})
	return err == nil && exited
}

func createJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	_, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)))
	if err != nil {
		_ = windows.CloseHandle(job)
		return 0, err
	}
	return job, nil
}

var getProcessIDOfThread = windows.NewLazySystemDLL("kernel32.dll").NewProc("GetProcessIdOfThread")

func resumePrimaryThread(process windows.Handle, pid uint32) error {
	// os/exec closes the primary thread handle. CREATE_SUSPENDED leaves its
	// sole thread idle so it can be found and resumed after job assignment.
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPTHREAD, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(snapshot)
	entry := windows.ThreadEntry32{}
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err := windows.Thread32First(snapshot, &entry); err == nil; err = windows.Thread32Next(snapshot, &entry) {
		if entry.OwnerProcessID != pid {
			continue
		}
		return resumeSingleThread(process, pid, entry.ThreadID)
	}
	return ErrNotOwned
}

func resumeSingleThread(process windows.Handle, pid, tid uint32) error {
	thread, err := windows.OpenThread(windows.THREAD_SUSPEND_RESUME|windows.THREAD_QUERY_LIMITED_INFORMATION, false, tid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(thread)
	owner, _, callErr := getProcessIDOfThread.Call(uintptr(thread))
	if owner == 0 {
		return callErr
	}
	state, err := windows.WaitForSingleObject(process, 0)
	if err != nil {
		return err
	}
	if owner != uintptr(pid) || state != uint32(windows.WAIT_TIMEOUT) {
		return ErrNotOwned
	}
	count, err := windows.ResumeThread(thread)
	if err == nil && count != 1 {
		return ErrNotOwned
	}
	return err
}
