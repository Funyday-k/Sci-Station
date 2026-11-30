//go:build windows

package credentials

import (
	"testing"
	"unsafe"
)

func TestCredentialStructureStaysPointerAligned(t *testing.T) {
	if unsafe.Sizeof(credentialW{})%unsafe.Alignof(uintptr(0)) != 0 {
		t.Fatalf("CREDENTIALW size %d is not pointer aligned", unsafe.Sizeof(credentialW{}))
	}
	if MaxStoredBytes() != credMaxCredentialBlob || Backend() != "Windows Credential Manager" || !Available() {
		t.Fatalf("windows vault contract backend=%q max=%d available=%v", Backend(), MaxStoredBytes(), Available())
	}
}
