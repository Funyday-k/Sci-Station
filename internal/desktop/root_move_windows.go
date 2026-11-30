//go:build windows

package desktop

import (
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

// renameRootExclusive is the local stand-in for platformfs.RenameNoReplace.
// The destination is rejected when it already exists.
func renameRootExclusive(dir *os.File, from, to string) error {
	if dir == nil || !safeRelativeName(from) || !safeRelativeName(to) {
		return os.ErrInvalid
	}
	source, err := ntOpenRelative(windows.Handle(dir.Fd()), from, windows.DELETE|windows.FILE_READ_ATTRIBUTES|windows.SYNCHRONIZE,
		windows.FILE_SYNCHRONOUS_IO_NONALERT|windows.FILE_OPEN_REPARSE_POINT|windows.FILE_OPEN_FOR_BACKUP_INTENT)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(source)
	return renameHandleNoReplace(source, windows.Handle(dir.Fd()), to)
}

type fileRenameInformation struct {
	ReplaceIfExists uint32
	RootDirectory   windows.Handle
	FileNameLength  uint32
	FileName        [1]uint16
}

func renameHandleNoReplace(source, directory windows.Handle, name string) error {
	encoded, err := windows.UTF16FromString(name)
	if err != nil {
		return err
	}
	nameBytes := len(encoded)*2 - 2
	if nameBytes <= 0 {
		return os.ErrInvalid
	}
	var sample fileRenameInformation
	buffer := make([]byte, int(unsafe.Offsetof(sample.FileName))+nameBytes)
	info := (*fileRenameInformation)(unsafe.Pointer(&buffer[0]))
	info.RootDirectory = directory
	info.FileNameLength = uint32(nameBytes)
	copy((*[1 << 20]uint16)(unsafe.Pointer(&info.FileName[0]))[:len(encoded)-1], encoded)
	var iosb windows.IO_STATUS_BLOCK
	err = windows.NtSetInformationFile(source, &iosb, &buffer[0], uint32(len(buffer)), windows.FileRenameInformation)
	if err != nil {
		return ntErrno(err)
	}
	return nil
}
