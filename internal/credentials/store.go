package credentials

import (
	"errors"
	"strings"
)

const credentialService = "com.funyday.scistation.desktop.credentials"
const availabilityProbe = "mineru:0000000000000000000000000000000000000000000000000000000000000000"

var errMalformed = errors.New("malformed credential")
var errInvalidAccount = errors.New("invalid credential account")

// secretVault is the operating-system store. It must not write a file or log a secret.
type secretVault interface {
	configured(target string) (bool, error)
	read(target string) (string, error)
	write(target, secret string) error
	remove(target string) error
}

type boundedStore struct {
	target string
	max    int
	vault  secretVault
}

func newBounded(account string, max int, vault secretVault) (Store, error) {
	if max < 1 || vault == nil {
		return nil, errInvalidAccount
	}
	target, err := secretTarget(account)
	if err != nil {
		return nil, err
	}
	return boundedStore{target: target, max: max, vault: vault}, nil
}

func secretTarget(account string) (string, error) {
	if len(account) < 8 || len(account) > 80 {
		return "", errInvalidAccount
	}
	for i := 0; i < len(account); i++ {
		c := account[i]
		if (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != ':' {
			return "", errInvalidAccount
		}
	}
	return credentialService + "/" + account, nil
}

func validSecret(value string, max int) bool {
	if len(value) == 0 || len(value) > max {
		return false
	}
	for i := 0; i < len(value); i++ {
		if value[i] < '!' || value[i] > '~' {
			return false
		}
	}
	return true
}

func (s boundedStore) Configured() (bool, error) {
	ok, err := s.vault.configured(s.target)
	if err != nil {
		return false, secretError(err)
	}
	return ok, nil
}

func (s boundedStore) Resolve() (string, error) {
	value, err := s.vault.read(s.target)
	if err != nil {
		return "", secretError(err)
	}
	if value == "" {
		return "", nil
	}
	if !validSecret(value, s.max) {
		return "", errMalformed
	}
	return value, nil
}

func (s boundedStore) Save(value string) error {
	if !validSecret(value, s.max) {
		return errMalformed
	}
	if err := s.vault.write(s.target, value); err != nil {
		return secretError(err)
	}
	return nil
}

func (s boundedStore) Delete() error {
	return secretError(s.vault.remove(s.target))
}

// secretError hides a vault failure without copying the rejected secret.
func secretError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, errMalformed) || errors.Is(err, errInvalidAccount) {
		return err
	}
	text := err.Error()
	if strings.Contains(text, "\n") || strings.Contains(text, "sk-") || len(text) > 160 {
		return errors.New("credential store operation failed")
	}
	return err
}
