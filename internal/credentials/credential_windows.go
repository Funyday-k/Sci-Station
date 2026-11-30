//go:build windows

package credentials

import (
	"errors"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// credentialManager stores generic credentials in Windows Credential Manager.
// The vault is encrypted for the interactive user. This process does not write
// a key file and does not put secret bytes in errors.
type credentialManager struct{}

const (
	credTypeGeneric         = 1
	credPersistLocalMachine = 2
	credMaxCredentialBlob   = 2560
)

// credentialW matches CREDENTIALW. Pointer fields keep native alignment.
type credentialW struct {
	Flags              uint32
	Type               uint32
	TargetName         *uint16
	Comment            *uint16
	LastWritten        windows.Filetime
	CredentialBlobSize uint32
	CredentialBlob     *byte
	Persist            uint32
	AttributeCount     uint32
	Attributes         uintptr
	TargetAlias        *uint16
	UserName           *uint16
}

var advapi = windows.NewLazySystemDLL("advapi32.dll")
var (
	procCredWrite  = advapi.NewProc("CredWriteW")
	procCredRead   = advapi.NewProc("CredReadW")
	procCredDelete = advapi.NewProc("CredDeleteW")
	procCredFree   = advapi.NewProc("CredFree")
)

func credStatus(target string) (bool, error) {
	raw, err := readCredential(target)
	if missingCredential(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	wipeCredential((*credentialW)(unsafe.Pointer(raw)))
	freeCredential(raw)
	return true, nil
}

func credRead(target string) (string, bool, error) {
	raw, err := readCredential(target)
	if missingCredential(err) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	cred := (*credentialW)(unsafe.Pointer(raw))
	size := uint32(0)
	var blob *byte
	if cred != nil {
		size = cred.CredentialBlobSize
		blob = cred.CredentialBlob
	}
	if cred == nil || blob == nil || size == 0 || size > credMaxCredentialBlob {
		wipeCredential(cred)
		freeCredential(raw)
		return "", false, errMalformed
	}
	buf := make([]byte, size)
	copy(buf, unsafe.Slice(blob, size))
	wipeCredential(cred)
	freeCredential(raw)
	value := string(buf)
	for i := range buf {
		buf[i] = 0
	}
	return value, true, nil
}

func credWrite(target, secret string) error {
	if secret == "" || len(secret) > credMaxCredentialBlob {
		return errMalformed
	}
	name, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	user, err := windows.UTF16PtrFromString("sci-station")
	if err != nil {
		return err
	}
	comment, err := windows.UTF16PtrFromString("Sci-Station")
	if err != nil {
		return err
	}
	blob := append([]byte(nil), secret...)
	entry := credentialW{
		Type:               credTypeGeneric,
		TargetName:         name,
		Comment:            comment,
		CredentialBlobSize: uint32(len(blob)),
		CredentialBlob:     &blob[0],
		Persist:            credPersistLocalMachine,
		UserName:           user,
	}
	err = winCall(procCredWrite, uintptr(unsafe.Pointer(&entry)), 0)
	for i := range blob {
		blob[i] = 0
	}
	runtime.KeepAlive(&entry)
	runtime.KeepAlive(name)
	runtime.KeepAlive(user)
	runtime.KeepAlive(comment)
	return err
}

func credDelete(target string) error {
	name, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	err = winCall(procCredDelete, uintptr(unsafe.Pointer(name)), uintptr(credTypeGeneric), 0)
	runtime.KeepAlive(name)
	if missingCredential(err) {
		return nil
	}
	return err
}

func readCredential(target string) (uintptr, error) {
	name, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return 0, err
	}
	var raw uintptr
	err = winCall(procCredRead, uintptr(unsafe.Pointer(name)), uintptr(credTypeGeneric), 0, uintptr(unsafe.Pointer(&raw)))
	runtime.KeepAlive(name)
	if err != nil {
		return 0, err
	}
	if raw == 0 {
		return 0, errMalformed
	}
	return raw, nil
}

func wipeCredential(cred *credentialW) {
	if cred == nil || cred.CredentialBlob == nil || cred.CredentialBlobSize == 0 || cred.CredentialBlobSize > credMaxCredentialBlob {
		return
	}
	buf := unsafe.Slice(cred.CredentialBlob, cred.CredentialBlobSize)
	for i := range buf {
		buf[i] = 0
	}
}

func freeCredential(raw uintptr) {
	if raw != 0 {
		_, _, _ = procCredFree.Call(raw)
	}
}

func winCall(proc *windows.LazyProc, args ...uintptr) error {
	r, _, err := proc.Call(args...)
	if r == 0 {
		if err == nil || errors.Is(err, syscall.Errno(0)) {
			return errors.New("credential store operation failed")
		}
		return err
	}
	return nil
}

func missingCredential(err error) bool {
	return errors.Is(err, windows.ERROR_NOT_FOUND) || errors.Is(err, windows.ERROR_FILE_NOT_FOUND)
}
