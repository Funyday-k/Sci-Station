//go:build windows

package credentials

import (
	"errors"
	"strings"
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

func TestWindowsCredentialWipeAndValidation(t *testing.T) {
	secret := []byte("fixture-secret-bytes")
	cred := &credentialW{
		CredentialBlobSize: uint32(len(secret)),
		CredentialBlob:     &secret[0],
	}
	wipeCredential(cred)
	for i, b := range secret {
		if b != 0 {
			t.Fatalf("wipeCredential left non-zero byte at %d: %d", i, b)
		}
	}

	// Nil, zero-length, and oversized structs must be ignored safely.
	wipeCredential(nil)
	wipeCredential(&credentialW{CredentialBlobSize: 0})
	wipeCredential(&credentialW{CredentialBlobSize: credMaxCredentialBlob + 1, CredentialBlob: &secret[0]})
	freeCredential(nil)

	if err := credWrite("Sci-Station/test-empty", ""); !errors.Is(err, errMalformed) {
		t.Fatalf("credWrite empty secret = %v, want errMalformed", err)
	}
	oversized := strings.Repeat("a", credMaxCredentialBlob+1)
	if err := credWrite("Sci-Station/test-oversized", oversized); !errors.Is(err, errMalformed) {
		t.Fatalf("credWrite oversized secret = %v, want errMalformed", err)
	}
}
