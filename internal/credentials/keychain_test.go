package credentials

import (
	"crypto/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAccountUsesCanonicalDataDirectory(t *testing.T) {
	root := t.TempDir()
	first := filepath.Join(root, "first")
	second := filepath.Join(root, "second")
	link := filepath.Join(root, "alias")
	for _, dir := range []string{first, second} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(first, link); err != nil {
		t.Fatal(err)
	}
	original, err := accountForDirectory(first)
	if err != nil || !strings.HasPrefix(original, "mineru:") || strings.Contains(original, root) {
		t.Fatalf("expected an opaque MinerU account: %v", err)
	}
	alias, err := accountForDirectory(link)
	if err != nil || alias != original {
		t.Fatalf("same data directory must reopen its existing credential: %v", err)
	}
	other, err := accountForDirectory(second)
	if err != nil || other == original {
		t.Fatalf("different data directories must have independent credentials: %v", err)
	}
}

// Run on a native release test host with a disposable OS login. The normal
// unit suite exercises the same bindings through an isolated vault fixture.
func TestNativeProviderSlotRoundTrip(t *testing.T) {
	if os.Getenv("SCI_STATION_PROVIDER_VAULT_SMOKE") != "1" {
		t.Skip("set SCI_STATION_PROVIDER_VAULT_SMOKE=1 to exercise the OS credential store")
	}
	accounts, err := OpenProviders(t.TempDir())
	if err != nil || accounts == nil {
		t.Fatal("native credential store unavailable", err)
	}
	const endpoint = "https://fixture.invalid/v1"
	const profile = "provider-slot-fixture"
	slot := ProviderSlotStore(accounts, profile, endpoint, "secondary")
	token := "fixture-" + rand.Text()
	if err := slot.Save(token); err != nil {
		t.Fatal("save isolated OS credential:", err)
	}
	t.Cleanup(func() {
		if err := slot.Delete(); err != nil {
			t.Error("remove isolated OS credential:", err)
		}
	})
	got, err := ProviderSlotStore(accounts, profile, endpoint, "secondary").Resolve()
	if err != nil || got != token {
		t.Fatal("saved slot did not resolve through the OS credential store", err)
	}
	for _, other := range []Store{ProviderSlotStore(accounts, profile, endpoint, DefaultProviderSlot), ProviderSlotStore(accounts, profile, "https://other.invalid/v1", "secondary")} {
		configured, err := other.Configured()
		if err != nil || configured {
			t.Fatal("unrelated OS credential binding", err)
		}
	}
	if err := slot.Delete(); err != nil {
		t.Fatal("delete isolated OS credential:", err)
	}
	configured, err := slot.Configured()
	if err != nil || configured {
		t.Fatal("OS credential still configured after deletion", err)
	}
}

func TestDisplayNameZhByPlatform(t *testing.T) {
	cases := map[string]string{
		"darwin":  "钥匙串",
		"windows": "Windows 凭据管理器",
		"linux":   "系统凭据库",
	}
	for goos, want := range cases {
		if got := displayNameZh(goos); got != want {
			t.Errorf("displayNameZh(%q) = %q, want %q", goos, got, want)
		}
	}
	if DisplayNameZh() == "" {
		t.Fatal("DisplayNameZh returned empty string")
	}
}
