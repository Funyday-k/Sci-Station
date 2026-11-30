//go:build (!darwin || !cgo) && !windows

package credentials

func newKeychain(string) Store { return nil }

func vaultName() string { return "" }

func maxStoredBytes() int { return 0 }
