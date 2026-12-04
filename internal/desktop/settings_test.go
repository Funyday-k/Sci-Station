package desktop

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"scistation.local/desktop/internal/meeting"
)

func TestOfficialCLIBaseMatchesCrossPlatform(t *testing.T) {
	cases := []struct {
		name string
		goos string
		seat string
		path string
		want bool
	}{
		{"darwin codex", "darwin", "codex", "/usr/local/bin/codex", true},
		{"darwin cursor agent", "darwin", "cursor", "/usr/local/bin/agent", true},
		{"darwin cursor-agent", "darwin", "cursor", "/usr/local/bin/cursor-agent", true},
		{"darwin rejects relative", "darwin", "codex", "codex", false},
		{"darwin rejects exe", "darwin", "codex", "/usr/local/bin/codex.exe", false},
		{"darwin rejects wrong name", "darwin", "codex", "/bin/sh", false},
		{"windows codex exe", "windows", "codex", `C:\Users\alice\AppData\Local\OpenAI\Codex\bin\v1\codex.exe`, true},
		{"windows codex forward slash", "windows", "codex", `C:/Users/alice/AppData/Local/OpenAI/Codex/codex.exe`, true},
		{"windows codex cmd", "windows", "codex", `C:\Users\alice\AppData\Roaming\npm\codex.cmd`, true},
		{"windows codex mixed case", "windows", "codex", `C:\Tools\Codex.EXE`, true},
		{"windows cursor agent exe", "windows", "cursor", `C:\Users\alice\AppData\Local\cursor-agent\agent.exe`, true},
		{"windows cursor-agent cmd", "windows", "cursor", `C:\Users\alice\AppData\Local\Programs\cursor\resources\app\bin\cursor-agent.cmd`, true},
		{"windows rejects bare name", "windows", "codex", `C:\Tools\codex`, false},
		{"windows rejects ps1", "windows", "codex", `C:\Tools\codex.ps1`, false},
		{"windows rejects double extension", "windows", "codex", `C:\Tools\codex.exe.bat`, false},
		{"windows rejects wrong binary", "windows", "codex", `C:\Windows\System32\cmd.exe`, false},
		{"windows rejects trailing slash", "windows", "codex", `C:\Tools\codex.exe\`, false},
		{"windows rejects unc backslash", "windows", "codex", `\\server\share\codex.exe`, false},
		{"windows rejects unc slash", "windows", "codex", `//server/share/codex.exe`, false},
		{"windows rejects extended device path", "windows", "codex", `\\?\C:\Tools\codex.exe`, false},
		{"windows rejects dot device path", "windows", "codex", `\\.\C:\Tools\codex.exe`, false},
		{"windows rejects drive relative", "windows", "codex", `C:codex.exe`, false},
		{"windows rejects root relative", "windows", "codex", `\Tools\codex.exe`, false},
		{"windows rejects parent ads", "windows", "codex", `C:\Tools:ads\codex.exe`, false},
		{"windows rejects file ads", "windows", "codex", `C:\Tools\codex.exe:stream`, false},
		{"windows rejects newline", "windows", "codex", "C:\\Tools\\codex.exe\n", false},
		{"unknown seat", "windows", "other", `C:\Tools\codex.exe`, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := validateOfficialCLIPathForOS(tc.goos, tc.seat, tc.path); got != tc.want {
				t.Fatalf("validateOfficialCLIPathForOS(%q, %q, %q) = %v, want %v", tc.goos, tc.seat, tc.path, got, tc.want)
			}
		})
	}
}

func TestSettingsAndDiagnosticsAcceptNativeCLIOverrides(t *testing.T) {
	dir := t.TempDir()
	binDir := t.TempDir()
	var codexPath, cursorPath, badPath string
	if runtime.GOOS == "windows" {
		codexPath = filepath.Join(binDir, "codex.cmd")
		cursorPath = filepath.Join(binDir, "cursor-agent.cmd")
		badPath = filepath.Join(binDir, "other.cmd")
		codexBody := "@echo off\r\nif \"%1\"==\"--version\" (\r\n  echo codex-cli 0.170.0\r\n  exit /b 0\r\n)\r\nif \"%1\"==\"login\" (\r\n  echo Logged in using ChatGPT\r\n  exit /b 0\r\n)\r\nexit /b 1\r\n"
		if err := os.WriteFile(codexPath, []byte(codexBody), 0600); err != nil {
			t.Fatal(err)
		}
		for _, p := range []string{cursorPath, badPath} {
			if err := os.WriteFile(p, []byte("@echo off\r\nexit /b 0\r\n"), 0600); err != nil {
				t.Fatal(err)
			}
		}
	} else {
		codexPath = filepath.Join(binDir, "codex")
		cursorPath = filepath.Join(binDir, "cursor-agent")
		badPath = filepath.Join(binDir, "other")
		codexBody := "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'codex-cli 0.170.0'; exit 0; fi\nif [ \"$1\" = \"login\" ]; then echo 'Logged in using ChatGPT'; exit 0; fi\nexit 1\n"
		if err := os.WriteFile(codexPath, []byte(codexBody), 0700); err != nil {
			t.Fatal(err)
		}
		for _, p := range []string{cursorPath, badPath} {
			if err := os.WriteFile(p, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
				t.Fatal(err)
			}
		}
	}

	store, err := openSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	engine, err := meeting.New(t.TempDir(), func(context.Context, string, string, string, string) (string, error) {
		return "", nil
	}, func() meeting.Settings { return store.get().Settings })
	if err != nil {
		t.Fatal(err)
	}
	host := openNavigationFixture(t, t.TempDir())
	host.meetings, host.prefs = engine, store
	var notified []string
	host.onAppearanceChanged = func(appearance string) {
		notified = append(notified, appearance)
	}
	api := host.serve(8765)

	post := func(path string, payload any) *httptest.ResponseRecorder {
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest("POST", "http://127.0.0.1:8765"+path, strings.NewReader(string(raw)))
		req.Header.Set(localRequestHeader, "1")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		api.ServeHTTP(w, req)
		return w
	}

	// On Windows, forward-slash drive-letter paths must also validate and discover cleanly.
	codexSubmit := codexPath
	if runtime.GOOS == "windows" {
		codexSubmit = filepath.ToSlash(codexPath)
	}
	w := post("/api/studio/settings", map[string]any{
		"appearance": "dark",
		"cli_paths":  map[string]string{"codex": codexSubmit, "cursor": cursorPath},
	})
	if w.Code != 200 {
		t.Fatalf("settings rejected valid CLI paths: status=%d body=%s", w.Code, w.Body.String())
	}
	if len(notified) != 1 || notified[0] != "dark" {
		t.Fatalf("appearance hook received %v, want [dark]", notified)
	}

	// Updating unrelated settings must not re-fire onAppearanceChanged.
	w = post("/api/studio/settings", map[string]any{"timeout": 200})
	if w.Code != 200 {
		t.Fatalf("settings timeout update failed: status=%d body=%s", w.Code, w.Body.String())
	}
	if len(notified) != 1 {
		t.Fatalf("appearance hook fired on unchanged appearance: %v", notified)
	}

	w = post("/api/studio/settings", map[string]any{
		"cli_paths": map[string]string{"codex": badPath},
	})
	if w.Code != 400 {
		t.Fatalf("settings accepted mismatched CLI basename: status=%d body=%s", w.Code, w.Body.String())
	}
	for field, value := range map[string]any{"magpie_port": 3425, "codex_transport": "magpie"} {
		w = post("/api/studio/settings", map[string]any{field: value})
		if w.Code != 400 {
			t.Fatalf("settings accepted retired field %q: status=%d body=%s", field, w.Code, w.Body.String())
		}
	}

	// Diagnostics preview must accept valid native CLI overrides and execute the check.
	w = post("/api/studio/diagnostics", map[string]any{
		"target":    "codex",
		"cli_paths": map[string]string{"codex": codexSubmit},
	})
	if w.Code != 200 {
		t.Fatalf("diagnostics preview rejected valid native CLI path: status=%d body=%s", w.Code, w.Body.String())
	}
	var diag diagnosticResult
	if err := json.Unmarshal(w.Body.Bytes(), &diag); err != nil {
		t.Fatalf("decode diagnostics response: %v", err)
	}
	codexDiag := diag.Sources["codex"]
	if !diag.Preview || codexDiag.State != "ready" || codexDiag.Version != "0.170.0" || codexDiag.LoginState != "logged_in" {
		t.Fatalf("unexpected codex diagnostics preview result: %+v", diag)
	}

	// Subsequent non-preview POST and GET must share the same normalized cache key even
	// when a Windows settings file holds forward slashes.
	if runtime.GOOS == "windows" {
		host.prefs.mu.Lock()
		host.prefs.prefs.CLIPaths["codex"] = filepath.ToSlash(codexPath)
		host.prefs.mu.Unlock()
	}
	w = post("/api/studio/diagnostics", map[string]any{"target": "codex"})
	if w.Code != 200 {
		t.Fatalf("diagnostics saved check failed: status=%d body=%s", w.Code, w.Body.String())
	}
	getReq := httptest.NewRequest("GET", "http://127.0.0.1:8765/api/studio/diagnostics", nil)
	getRec := httptest.NewRecorder()
	api.ServeHTTP(getRec, getReq)
	if getRec.Code != 200 {
		t.Fatalf("diagnostics GET failed: status=%d body=%s", getRec.Code, getRec.Body.String())
	}
	var cached diagnosticResult
	if err := json.Unmarshal(getRec.Body.Bytes(), &cached); err != nil {
		t.Fatalf("decode cached diagnostics: %v", err)
	}
	if cached.Sources["codex"].State != "ready" {
		t.Fatalf("cached diagnostics invalidated by path separator normalization: %+v", cached.Sources["codex"])
	}

	// Diagnostics preview must reject mismatched names and invalid Windows path forms.
	w = post("/api/studio/diagnostics", map[string]any{
		"target":    "codex",
		"cli_paths": map[string]string{"codex": badPath},
	})
	if w.Code != 400 {
		t.Fatalf("diagnostics accepted mismatched CLI basename: status=%d body=%s", w.Code, w.Body.String())
	}
	if runtime.GOOS == "windows" {
		for _, bad := range []string{
			filepath.Join(binDir, "codex.ps1"),
			`\\server\share\codex.exe`,
			`\\?\` + codexPath,
			codexPath + ":ads",
		} {
			w = post("/api/studio/diagnostics", map[string]any{
				"target":    "codex",
				"cli_paths": map[string]string{"codex": bad},
			})
			if w.Code != 400 {
				t.Fatalf("diagnostics accepted invalid Windows CLI override %q: status=%d body=%s", bad, w.Code, w.Body.String())
			}
		}
	}
}

func TestNativeMenuLabelsAdaptForWindowsAndKeepMacOS(t *testing.T) {
	if got := nativeMenuLabel("windows", "zh-Hans", "revealWorkspace"); got != "在文件资源管理器中显示工作区" {
		t.Fatalf("windows zh revealWorkspace = %q", got)
	}
	if got := nativeMenuLabel("windows", "en", "revealWorkspace"); got != "Reveal Workspace in File Explorer" {
		t.Fatalf("windows en revealWorkspace = %q", got)
	}
	if got := nativeMenuLabel("windows", "zh-Hans", "menuRevealPaperInFinder"); got != "在文件资源管理器中显示论文" {
		t.Fatalf("windows zh menuRevealPaperInFinder = %q", got)
	}
	if got := nativeMenuLabel("windows", "en", "menuRevealPaperInFinder"); got != "Reveal Paper in File Explorer" {
		t.Fatalf("windows en menuRevealPaperInFinder = %q", got)
	}
	if got := nativeMenuLabel("darwin", "en", "revealWorkspace"); !strings.Contains(got, "Finder") {
		t.Fatalf("darwin en revealWorkspace = %q, expected Finder label", got)
	}
	if got := nativeMenuLabel("darwin", "zh-Hans", "menuRevealPaperInFinder"); !strings.Contains(got, "Finder") {
		t.Fatalf("darwin zh menuRevealPaperInFinder = %q, expected Finder label", got)
	}
	if got := nativeMenuLabel("windows", "en", "toolbarSave"); got != interfaceText("en", "toolbarSave") {
		t.Fatalf("non-overridden key drifted: got %q want %q", got, interfaceText("en", "toolbarSave"))
	}
}
