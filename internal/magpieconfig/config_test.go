package magpieconfig

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestLocalModelSelection(t *testing.T) {
	home := t.TempDir()
	config := filepath.Join(home, ".config")
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", config)
	write := func(path string, value any) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		b, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(path, b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	spec := filepath.Join(home, "Fixture.app", "Contents", "Resources", AgentFile)
	write(spec, "test adapter")
	write(filepath.Join(config, "magpie", "plugins.json"), map[string][]Entry{"plugins": {{Spec: spec}}})
	for _, test := range []struct {
		name, address, extra string
		want                 error
	}{
		{"model and address", "http://127.0.0.1:4242/v1", "", nil},
		{"localhost alias", "http://localhost:4242/v1", "", nil},
		{"port override", "http://127.0.0.1:3425/v1", "", ErrConfig},
		{"old public identity field", "http://localhost:4242/v1", LoopbackIdentity, ErrConfig},
		{"old custom identity field", "http://localhost:4242/v1", "private-test-value", ErrConfig},
		{"external address", "https://example.invalid/v1", "", ErrConfig},
	} {
		t.Run(test.name, func(t *testing.T) {
			fields := map[string]string{"baseURL": test.address, "model": "fixture/model"}
			if test.extra != "" {
				fields["gatewayKey"] = test.extra
			}
			write(filepath.Join(config, AgentID, "connection.json"), fields)
			got, err := Load(4242)
			if !errors.Is(err, test.want) || got.Connected != (test.want == nil) || got.Port != 4242 {
				t.Fatalf("config=%+v, err=%v", got, err)
			}
			if got.Connected && got.Model != "fixture/model" {
				t.Fatalf("unexpected connection: %+v", got)
			}
		})
	}
}

func TestConnectionFileDoesNotReplaceUnsupportedConfiguration(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	if cfg, err := Load(3425); err != nil || cfg.Port != 3425 || cfg.Connected {
		t.Fatal(cfg, err)
	}
	if err := EnsureConnectionFile(); err != nil || !ConnectionFileExists() {
		t.Fatalf("create discoverable connection: %v", err)
	}
	if _, err := Load(3425); !errors.Is(err, ErrDisconnected) {
		t.Fatalf("empty connection: %v", err)
	}
	path, err := connectionPath()
	if err != nil {
		t.Fatal(err)
	}
	const saved = `{"baseURL":"http://localhost:4242/v1","model":"fixture/model","policy":"restricted"}`
	if err := os.WriteFile(path, []byte(saved), 0600); err != nil {
		t.Fatal(err)
	}
	if err := EnsureConnectionFile(); err != nil {
		t.Fatal(err)
	}
	if cfg, err := Load(3425); !errors.Is(err, ErrConfig) || cfg.Connected {
		t.Fatal(cfg, err)
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != saved {
		t.Fatalf("unsupported connection was changed: %v", err)
	}
}
