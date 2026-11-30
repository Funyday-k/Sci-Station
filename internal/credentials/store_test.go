package credentials

import (
	"errors"
	"os"
	"strings"
	"testing"
)

type memoryVault struct {
	items  map[string]string
	writes int
	fail   error
}

func (m *memoryVault) configured(target string) (bool, error) {
	if m.fail != nil {
		return false, m.fail
	}
	_, ok := m.items[target]
	return ok, nil
}

func (m *memoryVault) read(target string) (string, error) {
	if m.fail != nil {
		return "", m.fail
	}
	return m.items[target], nil
}

func (m *memoryVault) write(target, secret string) error {
	if m.fail != nil {
		return m.fail
	}
	if m.items == nil {
		m.items = map[string]string{}
	}
	m.items[target] = secret
	m.writes++
	return nil
}

func (m *memoryVault) remove(target string) error {
	if m.fail != nil {
		return m.fail
	}
	delete(m.items, target)
	return nil
}

func TestBoundedStoreKeepsSecretsOffDiskAndOutOfErrors(t *testing.T) {
	dir := t.TempDir()
	vault := &memoryVault{}
	account := "mineru:" + strings.Repeat("ab", 32)
	store, err := newBounded(account, 2560, vault)
	if err != nil {
		t.Fatal(err)
	}
	secret := "fixture-secret-value"
	if err := store.Save(secret); err != nil {
		t.Fatal(err)
	}
	got, err := store.Resolve()
	if err != nil || got != secret {
		t.Fatalf("resolve: %q %v", got, err)
	}
	configured, err := store.Configured()
	if err != nil || !configured {
		t.Fatalf("configured: %v %v", configured, err)
	}
	if !strings.HasPrefix(vault.itemsKeys()[0], credentialService+"/") || strings.Contains(vault.itemsKeys()[0], secret) || strings.Contains(vault.itemsKeys()[0], dir) {
		t.Fatal("credential target leaked the secret or a directory")
	}
	for _, rejected := range []string{"", "has space", "line\nbreak", strings.Repeat("a", 2561)} {
		err := store.Save(rejected)
		if err == nil || (rejected != "" && strings.Contains(err.Error(), rejected)) {
			t.Fatalf("rejected secret was stored or echoed: %v", err)
		}
	}
	if vault.writes != 1 {
		t.Fatalf("invalid secrets were written: %d", vault.writes)
	}
	vault.fail = errors.New("vault offline sk-fixturesecretvalue123456")
	value, err := store.Resolve()
	if value != "" || err == nil || strings.Contains(err.Error(), "sk-") || strings.Contains(err.Error(), secret) {
		t.Fatalf("failure leaked a secret: %q %v", value, err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 0 {
		t.Fatal("credential policy wrote a file", entries, err)
	}
	vault.fail = nil
	if err := store.Delete(); err != nil {
		t.Fatal(err)
	}
	if err := store.Delete(); err != nil {
		t.Fatal("second delete", err)
	}
	configured, err = store.Configured()
	if err != nil || configured {
		t.Fatal("deleted credential is still configured", configured, err)
	}
	value, err = store.Resolve()
	if value != "" || err != nil {
		t.Fatalf("deleted credential resolved: %q %v", value, err)
	}
}

func TestAccountsDoNotShareSecrets(t *testing.T) {
	vault := &memoryVault{}
	first, err := newBounded("mineru:"+strings.Repeat("a", 64), 32, vault)
	if err != nil {
		t.Fatal(err)
	}
	second, err := newBounded("llm:"+strings.Repeat("b", 64), 32, vault)
	if err != nil {
		t.Fatal(err)
	}
	if err := first.Save("fixture-one"); err != nil {
		t.Fatal(err)
	}
	if err := second.Save("fixture-two"); err != nil {
		t.Fatal(err)
	}
	got, err := first.Resolve()
	if err != nil || got != "fixture-one" {
		t.Fatal(got, err)
	}
	if _, err := newBounded(`mineru:..\secret`, 32, vault); err == nil {
		t.Fatal("path-like account accepted")
	}
	if store, err := newBounded("mineru:"+strings.Repeat("c", 64), 32, nil); err == nil || store != nil {
		t.Fatal("nil vault opened a store", err)
	}
}

func TestOpenDoesNotWriteASecretFile(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if Available() != (store != nil) || Available() == (Backend() == "") || (Available() && MaxStoredBytes() == 0) {
		t.Fatalf("vault contract available=%v store=%v backend=%q max=%d", Available(), store != nil, Backend(), MaxStoredBytes())
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 0 {
		t.Fatal("opening a credential scope wrote a file", entries, err)
	}
}

func (m *memoryVault) itemsKeys() []string {
	out := make([]string, 0, len(m.items))
	for key := range m.items {
		out = append(out, key)
	}
	return out
}
