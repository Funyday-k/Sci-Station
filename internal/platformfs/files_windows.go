package platformfs

import (
	"encoding/binary"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const ErrLockBusy = windows.ERROR_LOCK_VIOLATION

func validOSName(name string) bool {
	if strings.ContainsAny(name, `<>:"|?*`) || strings.HasSuffix(name, " ") || strings.HasSuffix(name, ".") {
		return false
	}
	// IsLocal checks reserved names with extensions against the running OS.
	// Check the bare stem too so names such as CON.txt stay excluded on Win11.
	stem, _, _ := strings.Cut(name, ".")
	stem = strings.TrimRight(stem, " ")
	return stem == "" || filepath.IsLocal(stem)
}

func IsLink(info fs.FileInfo) bool {
	data, ok := info.Sys().(*syscall.Win32FileAttributeData)
	return !ok || data.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

func ntError(err error) error {
	if s, ok := err.(windows.NTStatus); ok {
		if s == windows.STATUS_REPARSE_POINT_ENCOUNTERED {
			return fs.ErrPermission
		}
		return s.Errno()
	}
	return err
}

// ntEntry takes exactly one entry relative to a live parent. Opening the
// reparse point itself also permits inspection of tags that Windows would
// otherwise handle transparently (including non-symlink reparse tags).
func ntEntry(dir *os.File, name string, access, disposition, options, attrs uint32, sd *windows.SECURITY_DESCRIPTOR) (windows.Handle, error) {
	if !ValidName(name) {
		return 0, fs.ErrInvalid
	}
	n, err := windows.NewNTUnicodeString(name)
	if err != nil {
		return 0, err
	}
	oa := windows.OBJECT_ATTRIBUTES{
		RootDirectory: windows.Handle(dir.Fd()), ObjectName: n, SecurityDescriptor: sd,
		Attributes: windows.OBJ_CASE_INSENSITIVE | windows.OBJ_DONT_REPARSE,
	}
	oa.Length = uint32(unsafe.Sizeof(oa))
	var h windows.Handle
	err = windows.NtCreateFile(&h, access|windows.SYNCHRONIZE|windows.FILE_READ_ATTRIBUTES, &oa,
		&windows.IO_STATUS_BLOCK{}, nil, attrs, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		disposition, options|windows.FILE_OPEN_REPARSE_POINT|windows.FILE_SYNCHRONOUS_IO_NONALERT, 0, 0)
	runtime.KeepAlive(dir)
	if err != nil {
		return 0, &os.PathError{Op: "openat", Path: name, Err: ntError(err)}
	}
	var st windows.ByHandleFileInformation
	err = windows.GetFileInformationByHandle(h, &st)
	if err == nil && st.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		err = fs.ErrPermission
	}
	if err == nil {
		err = checkEntryName(h, name)
	}
	if err != nil {
		windows.CloseHandle(h)
		return 0, &os.PathError{Op: "openat", Path: name, Err: err}
	}
	return h, nil
}

// A DOS short alias could otherwise bypass exclusions on a directory or file.
func checkEntryName(h windows.Handle, name string) error {
	const volumeNameNone = 4
	path, err := finalName(h, volumeNameNone)
	if err != nil {
		return err
	}
	actual := filepath.Base(path)
	if actual != name && !sameASCIICase(actual, name) {
		return fs.ErrPermission
	}
	return nil
}

func finalName(h windows.Handle, flags uint32) (string, error) {
	var initial [512]uint16
	buf := initial[:]
	for {
		n, err := windows.GetFinalPathNameByHandle(h, &buf[0], uint32(len(buf)), flags)
		if err != nil {
			return "", err
		}
		if int(n) < len(buf) {
			return windows.UTF16ToString(buf[:n]), nil
		}
		if n > 32768 {
			return "", fs.ErrInvalid
		}
		buf = make([]uint16, n+1)
	}
}

// FinalPath returns an OS-usable, normalized name. Volume GUIDs identify
// local files even when opened through a different drive-letter mapping.
func FinalPath(f *os.File) (string, error) {
	defer runtime.KeepAlive(f)
	const volumeNameGUID = 1
	path, err := finalName(windows.Handle(f.Fd()), volumeNameGUID)
	if err == nil {
		return path, nil
	}
	path, err = finalName(windows.Handle(f.Fd()), 0)
	if err != nil {
		return "", err
	}
	const unc = `\\?\UNC\`
	if !strings.HasPrefix(strings.ToUpper(path), unc) {
		return "", fs.ErrPermission
	}
	return `\\` + path[len(unc):], nil
}

func sameASCIICase(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := 0; i < len(a); i++ {
		x, y := a[i], b[i]
		if x == y {
			continue
		}
		if x >= 'A' && x <= 'Z' {
			x += 'a' - 'A'
		}
		if y >= 'A' && y <= 'Z' {
			y += 'a' - 'A'
		}
		if x != y {
			return false
		}
	}
	return true
}

func openEntry(root *os.Root, name string, flags int, mode fs.FileMode, directory bool) (*os.File, error) {
	var sd *windows.SECURITY_DESCRIPTOR
	if flags&os.O_CREATE != 0 && mode.Perm()&0077 == 0 {
		var err error
		sd, err = privateDescriptor()
		if err != nil {
			return nil, err
		}
	}
	return openWithSecurity(root, name, flags, mode, directory, sd)
}

var privateDescriptor = sync.OnceValues(func() (*windows.SECURITY_DESCRIPTOR, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, err
	}
	// Protected DACL. Child files and directories inherit access for the
	// creating account and SYSTEM even when the root's parent is shared.
	return windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;" + user.User.Sid.String() + ")(A;OICI;FA;;;SY)")
})

func Mkdir(root *os.Root, name string, mode fs.FileMode) error {
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	var sd *windows.SECURITY_DESCRIPTOR
	if mode.Perm()&0077 == 0 {
		sd, err = privateDescriptor()
		if err != nil {
			return err
		}
	}
	h, err := ntEntry(dir, name, windows.FILE_GENERIC_READ, windows.FILE_CREATE, windows.FILE_DIRECTORY_FILE, windows.FILE_ATTRIBUTE_NORMAL, sd)
	if err != nil {
		return err
	}
	return windows.CloseHandle(h)
}

// OpenStagedFile preserves the original object's owner, group and DACL when
// replacing it. Selecting a security descriptor at creation protects staged
// bytes even in a shared directory.
func OpenStagedFile(root *os.Root, name, target string, mode fs.FileMode, exists bool) (*os.File, error) {
	var sd *windows.SECURITY_DESCRIPTOR
	if exists {
		f, err := OpenFile(root, target, os.O_RDONLY, 0)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		sd, err = windows.GetSecurityInfo(windows.Handle(f.Fd()), windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.GROUP_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			return nil, err
		}
	}
	return openWithSecurity(root, name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode, false, sd)
}

func openWithSecurity(root *os.Root, name string, flags int, mode fs.FileMode, directory bool, sd *windows.SECURITY_DESCRIPTOR) (*os.File, error) {
	parent, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	defer parent.Close()
	access := uint32(windows.FILE_GENERIC_READ)
	switch flags & (os.O_WRONLY | os.O_RDWR) {
	case os.O_WRONLY:
		access = windows.FILE_GENERIC_WRITE
	case os.O_RDWR:
		access |= windows.FILE_GENERIC_WRITE
	}
	if flags&os.O_APPEND != 0 {
		access = access&^windows.FILE_WRITE_DATA | windows.FILE_APPEND_DATA
	}
	options := uint32(windows.FILE_NON_DIRECTORY_FILE)
	if directory {
		options = windows.FILE_DIRECTORY_FILE
	}
	if flags&os.O_SYNC != 0 {
		options |= windows.FILE_WRITE_THROUGH
	}
	disposition := uint32(windows.FILE_OPEN)
	if flags&os.O_CREATE != 0 {
		disposition = windows.FILE_OPEN_IF
		if flags&os.O_EXCL != 0 {
			disposition = windows.FILE_CREATE
		}
	}
	attrs := uint32(windows.FILE_ATTRIBUTE_NORMAL)
	if flags&os.O_CREATE != 0 && mode.Perm()&0200 == 0 {
		attrs = windows.FILE_ATTRIBUTE_READONLY
	}
	h, err := ntEntry(parent, name, access, disposition, options, attrs, sd)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(h), filepath.Join(root.Name(), name)), nil
}

func Identity(f *os.File) (FileID, error) {
	id, err := identityFromHandle(windows.Handle(f.Fd()))
	runtime.KeepAlive(f)
	return id, err
}

func identityFromHandle(h windows.Handle) (FileID, error) {
	var info windows.ByHandleFileInformation
	err := windows.GetFileInformationByHandle(h, &info)
	if err != nil {
		return FileID{}, err
	}
	if info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return FileID{}, fs.ErrPermission
	}
	var id struct {
		Volume uint64
		Index  [16]byte
	}
	err = windows.GetFileInformationByHandleEx(h, windows.FileIdInfo, (*byte)(unsafe.Pointer(&id)), uint32(unsafe.Sizeof(id)))
	if err != nil {
		return FileID{}, err
	}
	inode := binary.LittleEndian.Uint64(id.Index[:8])
	// The existing grant format has a 64-bit inode. Reject an unrepresentable
	// ID instead of granting another object with the same low 64 bits.
	if inode == 0 || binary.LittleEndian.Uint64(id.Index[8:]) != 0 {
		return FileID{}, fs.ErrPermission
	}
	return FileID{Device: id.Volume, Inode: inode, Links: uint64(info.NumberOfLinks)}, nil
}

// Windows locks are mandatory. Reserve a byte past all application data so
// metadata reads (including a snapshot's read of its own lock file) can
// still open and read the file. All participants lock this same byte.
func lockOffset() *windows.Overlapped {
	return &windows.Overlapped{OffsetHigh: 0x7fffffff, Offset: 0xfffffffe}
}

func Lock(f *os.File, exclusive, nonblocking bool) error {
	var flags uint32
	if exclusive {
		flags |= windows.LOCKFILE_EXCLUSIVE_LOCK
	}
	if nonblocking {
		flags |= windows.LOCKFILE_FAIL_IMMEDIATELY
	}
	err := windows.LockFileEx(windows.Handle(f.Fd()), flags, 0, 1, 0, lockOffset())
	runtime.KeepAlive(f)
	return err
}
func Unlock(f *os.File) error {
	err := windows.UnlockFileEx(windows.Handle(f.Fd()), 0, 1, 0, lockOffset())
	runtime.KeepAlive(f)
	return err
}

// Windows has no unprivileged directory fsync. Writers flush the staged
// file before publishing it with a single filesystem rename.
func SyncDirectory(f *os.File) error { return nil }

func RenameNoReplaceAt(from *os.File, old string, to *os.File, next string) error {
	return renameAt(from, old, to, next, false, nil)
}

// RenameNoReplaceIdentity atomically renames old to next within dir only if
// the opened source handle's volume and inode still match expected and next
// does not already exist.
func RenameNoReplaceIdentity(dir *os.File, old, next string, expected FileID) error {
	if expected.Inode == 0 {
		return fs.ErrInvalid
	}
	return renameAt(dir, old, dir, next, false, &expected)
}

func Rename(from *os.File, old string, to *os.File, next string) error {
	return renameAt(from, old, to, next, true, nil)
}

func renameAt(from *os.File, old string, to *os.File, next string, replace bool, expected *FileID) error {
	if !ValidName(next) {
		return fs.ErrInvalid
	}
	target, err := windows.UTF16FromString(next)
	if err != nil || len(target) > 256 {
		return fs.ErrInvalid
	}
	h, err := ntEntry(from, old, windows.DELETE, windows.FILE_OPEN, 0, windows.FILE_ATTRIBUTE_NORMAL, nil)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	if expected != nil {
		id, err := identityFromHandle(h)
		if err != nil {
			return err
		}
		if id.Device != expected.Device || id.Inode != expected.Inode {
			return fs.ErrPermission
		}
	}
	// FILE_RENAME_INFORMATION stores the target relative to RootDirectory.
	var data struct {
		Flags  uint32
		Root   windows.Handle
		Length uint32
		Name   [256]uint16
	}
	class := uint32(windows.FileRenameInformation)
	if replace {
		// An app-owned document may already be read-only or open in a viewer.
		// The kernel checks the target's DELETE and WRITE_ATTRIBUTES rights.
		// Existing delete-sharing handles retain their old contents.
		const fileRenameInformationEx = 65
		class = fileRenameInformationEx
		data.Flags = windows.FILE_RENAME_REPLACE_IF_EXISTS | windows.FILE_RENAME_POSIX_SEMANTICS | windows.FILE_RENAME_IGNORE_READONLY_ATTRIBUTE
	}
	data.Root = windows.Handle(to.Fd())
	data.Length = uint32(len(target)-1) * 2
	copy(data.Name[:], target)
	err = windows.NtSetInformationFile(h, &windows.IO_STATUS_BLOCK{}, (*byte)(unsafe.Pointer(&data)), uint32(unsafe.Sizeof(data)), class)
	// Older filesystem drivers may only implement the original atomic rename.
	// Do not change attributes or delete the destination to force publication.
	if replace && (err == windows.STATUS_INVALID_INFO_CLASS || err == windows.STATUS_NOT_SUPPORTED || err == windows.STATUS_INVALID_PARAMETER) {
		data.Flags = windows.FILE_RENAME_REPLACE_IF_EXISTS
		err = windows.NtSetInformationFile(h, &windows.IO_STATUS_BLOCK{}, (*byte)(unsafe.Pointer(&data)), uint32(unsafe.Sizeof(data)), windows.FileRenameInformation)
	}
	runtime.KeepAlive(to)
	return ntError(err)
}
