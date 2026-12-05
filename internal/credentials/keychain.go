// Package credentials stores app-managed secrets in the operating-system vault.
// Darwin uses the macOS Keychain. Windows uses Credential Manager. Both stay
// behind Store. A build that cannot open the vault returns a nil Store from
// Open and WorkspaceStores; callers fail closed and must not write a secret file.
package credentials

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
)

// Store represents the MinerU credential for one workstation data directory.
type Store interface {
	Configured() (bool, error)
	Resolve() (string, error)
	Save(value string) error
	Delete() error
}

// Open scopes the credential to the canonical local data directory. It never
// reads the vault or inspects legacy settings. Unsupported builds return nil.
func Open(dir string) (Store, error) {
	account, err := accountForDirectory(dir)
	if err != nil {
		return nil, err
	}
	return newKeychain(account), nil
}

// OpenProviders scopes each key to one workstation, profile, and endpoint.
// Copying the metadata or changing its endpoint cannot carry the key with it.
func OpenProviders(dir string) (func(profileID, endpoint string) Store, error) {
	scope, err := accountForDirectory(dir)
	if err != nil {
		return nil, err
	}
	return providers(scope)
}
func providers(scope string) (func(string, string) Store, error) {
	if newKeychain(scope) == nil {
		return nil, nil
	}
	return func(profileID, endpoint string) Store {
		account := sha256.Sum256([]byte(scope + "\x00" + profileID + "\x00" + endpoint))
		return newKeychain(fmt.Sprintf("llm:%x", account))
	}, nil
}

func accountForDirectory(dir string) (string, error) {
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	canonical, err := filepath.EvalSymlinks(absolute)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("mineru:%x", sha256.Sum256([]byte(canonical))), nil
}

// Backend names the OS vault used for stored secrets. It is empty when this
// build cannot store them. The name is not a file path.
func Backend() string { return vaultName() }

// DisplayNameZh returns the localized Chinese display name of the OS
// credential vault for user-facing error and log messages.
func DisplayNameZh() string { return displayNameZh(runtime.GOOS) }

func displayNameZh(goos string) string {
	switch goos {
	case "darwin":
		return "钥匙串"
	case "windows":
		return "Windows 凭据管理器"
	default:
		return "系统凭据库"
	}
}

// Available reports whether Backend can accept a secret. False means callers
// fail closed and do not create a replacement file.
func Available() bool { return newKeychain(availabilityProbe) != nil }

// MaxStoredBytes is the largest secret this vault accepts. Zero means unavailable.
func MaxStoredBytes() int { return maxStoredBytes() }

// WorkspaceStores accepts only an identity resolved by the desktop registry.
// Existing accounts use the same canonical-path digest as Open and OpenProviders.
func WorkspaceStores(identity string) (Store, func(string, string) Store, error) {
	b, err := hex.DecodeString(identity)
	if err != nil || len(b) != sha256.Size {
		return nil, nil, fmt.Errorf("invalid workspace identity")
	}
	account := "mineru:" + identity
	profiles, err := providers(account)
	return newKeychain(account), profiles, err
}

// DefaultProviderSlot preserves the original profile's account even when its
// position changes. Named slots use a separate identity inside the same vault.
const DefaultProviderSlot = "default"

func ProviderSlotStore(open func(string, string) Store, profileID, endpoint, slot string) Store {
	if open == nil || profileID == "" || endpoint == "" || slot == "" ||
		strings.ContainsRune(profileID, 0) || strings.ContainsRune(endpoint, 0) || strings.ContainsRune(slot, 0) {
		return nil
	}
	if slot != DefaultProviderSlot {
		// Profile and slot IDs are validated metadata and cannot contain NUL.
		profileID += "\x00slot:" + slot
	}
	return open(profileID, endpoint)
}
