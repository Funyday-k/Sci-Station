//go:build windows

package desktop

import (
	"errors"
	"os/exec"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var commandJobs sync.Map

func prepareCommandTree(cmd *exec.Cmd) error {
	if cmd == nil {
		return errors.New("process not started")
	}
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		windows.CloseHandle(job)
		return err
	}
	commandJobs.Store(cmd, job)
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_NEW_PROCESS_GROUP
	cmd.Cancel = func() error { return stopCommandTree(cmd, false) }
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = commandTreeWait
	}
	return nil
}

func bindCommandTree(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return errors.New("process not started")
	}
	job, ok := commandJobs.Load(cmd)
	if !ok {
		return errors.New("process tree was not prepared")
	}
	handle, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid))
	if err != nil {
		_ = cmd.Process.Kill()
		return err
	}
	defer windows.CloseHandle(handle)
	if err := windows.AssignProcessToJobObject(job.(windows.Handle), handle); err != nil {
		_ = windows.TerminateProcess(handle, 1)
		return err
	}
	return nil
}

func stopCommandTree(cmd *exec.Cmd, graceful bool) error {
	if cmd == nil || cmd.Process == nil {
		return errors.New("process not started")
	}
	if graceful {
		return windows.GenerateConsoleCtrlEvent(windows.CTRL_BREAK_EVENT, uint32(cmd.Process.Pid))
	}
	var jobErr error
	if job, ok := commandJobs.Load(cmd); ok {
		jobErr = windows.TerminateJobObject(job.(windows.Handle), 1)
	}
	killErr := cmd.Process.Kill()
	if jobErr != nil {
		return jobErr
	}
	return killErr
}

func releaseCommandTree(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if job, ok := commandJobs.LoadAndDelete(cmd); ok {
		windows.CloseHandle(job.(windows.Handle))
	}
}
