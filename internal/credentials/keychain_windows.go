//go:build windows

package credentials

func newKeychain(account string) Store {
	store, err := newBounded(account, credMaxCredentialBlob, credentialManager{})
	if err != nil {
		return nil
	}
	return store
}

func vaultName() string { return "Windows Credential Manager" }

func maxStoredBytes() int { return credMaxCredentialBlob }

func (credentialManager) configured(target string) (bool, error) {
	return credStatus(target)
}

func (credentialManager) read(target string) (string, error) {
	value, found, err := credRead(target)
	if err != nil || !found {
		return "", err
	}
	return value, nil
}

func (credentialManager) write(target, secret string) error {
	return credWrite(target, secret)
}

func (credentialManager) remove(target string) error {
	return credDelete(target)
}
