package cli

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func mockCLI(t *testing.T, body string) string {
	t.Helper()
	name := "mock-client"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, []byte("#!/bin/sh\nset -eu\n"+body+"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestDiscoverExplicitOverride(t *testing.T) {
	path := mockCLI(t, "exit 0")
	info := Discover("codex", path)
	if !info.Available || info.Path != path {
		t.Fatalf("unexpected executable discovery: %#v", info)
	}
	if Discover("codex", path+"-missing").Available {
		t.Fatal("missing explicit override fell back to another executable")
	}
	if Discover("other", path).Available {
		t.Fatal("unknown seat must not be available")
	}
}

func TestDiscoverWithFinderPath(t *testing.T) {
	home := t.TempDir()
	bin := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(bin, 0700); err != nil {
		t.Fatal(err)
	}
	name := "agent"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	path := filepath.Join(bin, name)
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	if runtime.GOOS == "windows" {
		t.Setenv("USERPROFILE", home)
		t.Setenv("APPDATA", filepath.Join(home, "AppData", "Roaming"))
		t.Setenv("LOCALAPPDATA", filepath.Join(home, "AppData", "Local"))
		t.Setenv("PNPM_HOME", "")
	}
	t.Setenv("PATH", "")
	if info := Discover("cursor", ""); !info.Available || info.Path != path {
		t.Fatalf("Finder launch discovery failed: %#v", info)
	}
}

func TestWindowsDiscoverCodexDesktopAndNpmCmd(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows-specific CLI layout test")
	}
	home := t.TempDir()
	appData := filepath.Join(home, "AppData", "Roaming")
	localAppData := filepath.Join(home, "AppData", "Local")
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("APPDATA", appData)
	t.Setenv("LOCALAPPDATA", localAppData)
	t.Setenv("PNPM_HOME", "")
	t.Setenv("PATH", "")

	older := filepath.Join(localAppData, "OpenAI", "Codex", "bin", "0.155.0", "codex.exe")
	newer := filepath.Join(localAppData, "OpenAI", "Codex", "bin", "0.169.0", "codex.exe")
	for _, p := range []string{older, newer} {
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("MZ"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if info := Discover("codex", ""); !info.Available || info.Path != newer {
		t.Fatalf("expected newest Codex Desktop binary %q, got %#v", newer, info)
	}

	npmCmd := filepath.Join(appData, "npm", "codex.cmd")
	if err := os.MkdirAll(filepath.Dir(npmCmd), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(npmCmd, []byte("@echo off\r\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if info := Discover("codex", ""); !info.Available || info.Path != npmCmd {
		t.Fatalf("expected APPDATA npm shim %q, got %#v", npmCmd, info)
	}

	// Forward-slash Windows overrides must resolve directly rather than falling back to PATH.
	forward := filepath.ToSlash(npmCmd)
	if info := Discover("codex", forward); !info.Available || info.Path != npmCmd {
		t.Fatalf("expected forward-slash override %q to resolve to %q, got %#v", forward, npmCmd, info)
	}
	missingForward := filepath.ToSlash(filepath.Join(home, "missing", "codex.cmd"))
	if info := Discover("codex", missingForward); info.Available {
		t.Fatalf("missing forward-slash override fell back to PATH: %#v", info)
	}
}

func TestProgramNamesStayBareOnUnix(t *testing.T) {
	names := programNames("codex")
	if runtime.GOOS == "windows" {
		if len(names) < 1 || names[0] != "codex.exe" {
			t.Fatal(names)
		}
		return
	}
	if len(names) != 1 || names[0] != "codex" {
		t.Fatal(names)
	}
	paths := knownCLIPaths("codex")
	if len(paths) != 2 {
		t.Fatal(paths)
	}
}

func TestNewestMatchingPathsOrdersByModTimeAndBounds(t *testing.T) {
	root := t.TempDir()
	older := filepath.Join(root, "0.155.0", "codex.exe")
	newer := filepath.Join(root, "0.169.0", "codex.exe")
	for _, p := range []string{older, newer} {
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("MZ"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	got := newestMatchingPaths(filepath.Join(root, "*", "codex.exe"), 1)
	if len(got) != 1 || got[0] != newer {
		t.Fatalf("newestMatchingPaths = %v, want [%q]", got, newer)
	}
	if empty := newestMatchingPaths(filepath.Join(root, "missing", "*"), 4); len(empty) != 0 {
		t.Fatalf("expected empty slice, got %v", empty)
	}
}
