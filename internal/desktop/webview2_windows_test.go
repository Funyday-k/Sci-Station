//go:build windows

package desktop

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func TestWebView2CompatibleVersion(t *testing.T) {
	valid := []string{"131.0.2903.70", "86.0.616.0", "86.0.616.1", "87.0.0.0", "134.0.3124.83 beta", " 120.0.2210.91 "}
	for _, raw := range valid {
		if !isCompatibleWebView2Version(raw) {
			t.Fatalf("expected compatible WebView2 version for %q", raw)
		}
	}
	invalid := []string{"", " ", "0", "0.0.0.0", "85.9.999.99", "86.0.615.99", "1.2.3.4.5", "131.0.beta.1", "131..1", "-1.0.0.0", "9999999999999.0.0.0"}
	for _, raw := range invalid {
		if isCompatibleWebView2Version(raw) {
			t.Fatalf("expected incompatible WebView2 version for %q", raw)
		}
	}
}

func TestWebView2RuntimeDetectionMatchesWailsLoader(t *testing.T) {
	origState := windowsWebView2ClientState
	origFile := windowsWebView2FileExists
	t.Cleanup(func() {
		windowsWebView2ClientState = origState
		windowsWebView2FileExists = origFile
	})

	// Env override alone must not satisfy preflight because Wails clears it during init.
	t.Setenv("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", t.TempDir())
	windowsWebView2ClientState = func(registry.Key, string) (string, error) { return "", os.ErrNotExist }
	windowsWebView2FileExists = func(string) bool { return false }
	if hasWebView2RuntimeForArch("amd64") {
		t.Fatal("expected missing WebView2 runtime when ClientState registry keys are absent")
	}

	// Stale ClientState pointing to a directory whose EmbeddedBrowserWebView.dll is missing must fail.
	runtimeRoot := filepath.Join(t.TempDir(), "134.0.3124.83")
	windowsWebView2ClientState = func(root registry.Key, subkey string) (string, error) {
		if root == registry.LOCAL_MACHINE && subkey == webView2ClientStatePrefix+webView2ChannelGUIDs[0] {
			return runtimeRoot, nil
		}
		return "", os.ErrNotExist
	}
	windowsWebView2FileExists = regularWindowsFileExists
	if hasWebView2RuntimeForArch("amd64") {
		t.Fatal("expected stale WebView2 ClientState without EmbeddedBrowserWebView.dll to fail")
	}

	// Version below Wails minimum (86.0.616.0) must fail even if DLL exists.
	oldRoot := filepath.Join(t.TempDir(), "85.0.500.1")
	oldDLL := filepath.Join(oldRoot, "EBWebView", "x64", "EmbeddedBrowserWebView.dll")
	if err := os.MkdirAll(filepath.Dir(oldDLL), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(oldDLL, []byte("stub"), 0600); err != nil {
		t.Fatal(err)
	}
	windowsWebView2ClientState = func(root registry.Key, subkey string) (string, error) {
		if root == registry.CURRENT_USER && subkey == webView2ClientStatePrefix+webView2ChannelGUIDs[0] {
			return oldRoot, nil
		}
		return "", os.ErrNotExist
	}
	if hasWebView2RuntimeForArch("amd64") {
		t.Fatal("expected WebView2 version below 86.0.616.0 to fail")
	}

	// Valid HKCU Evergreen or Edge Beta/Dev/Canary ClientState with matching x64 DLL succeeds.
	validDLL := filepath.Join(runtimeRoot, "EBWebView", "x64", "EmbeddedBrowserWebView.dll")
	if err := os.MkdirAll(filepath.Dir(validDLL), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(validDLL, []byte("stub"), 0600); err != nil {
		t.Fatal(err)
	}
	windowsWebView2ClientState = func(root registry.Key, subkey string) (string, error) {
		if root == registry.CURRENT_USER && subkey == webView2ClientStatePrefix+webView2ChannelGUIDs[1] {
			return runtimeRoot, nil
		}
		return "", os.ErrNotExist
	}
	if !hasWebView2RuntimeForArch("amd64") {
		t.Fatal("expected compatible ClientState with x64 EmbeddedBrowserWebView.dll to pass")
	}
	if hasWebView2RuntimeForArch("arm64") {
		t.Fatal("expected arm64 preflight to require arm64 EmbeddedBrowserWebView.dll")
	}
}

func TestWindowsStartupErrorCopyAndReporting(t *testing.T) {
	origShow := showWindowsErrorDialog
	t.Cleanup(func() { showWindowsErrorDialog = origShow })

	zhTitle, zhMsg := windowsStartupErrorCopy("zh-Hans", errWebView2RuntimeMissing)
	if !strings.Contains(zhTitle, "WebView2") || !strings.Contains(zhMsg, webView2DownloadURL) {
		t.Fatalf("unexpected zh WebView2 copy: title=%q msg=%q", zhTitle, zhMsg)
	}
	enTitle, enMsg := windowsStartupErrorCopy("en", errWebView2RuntimeMissing)
	if !strings.Contains(enTitle, "WebView2") || !strings.Contains(enMsg, webView2DownloadURL) {
		t.Fatalf("unexpected en WebView2 copy: title=%q msg=%q", enTitle, enMsg)
	}
	genTitle, genMsg := windowsStartupErrorCopy("en", errors.New("port unavailable"))
	if !strings.Contains(genTitle, "Sci-Station") || !strings.Contains(genMsg, "port unavailable") {
		t.Fatalf("unexpected generic copy: title=%q msg=%q", genTitle, genMsg)
	}

	var gotTitle, gotMsg string
	calls := 0
	showWindowsErrorDialog = func(title, message string) {
		calls++
		gotTitle, gotMsg = title, message
	}
	t.Setenv("SCI_STATION_NO_STARTUP_DIALOG", "")
	reportWindowsStartupError("en", errWebView2RuntimeMissing)
	if calls != 1 || gotTitle != enTitle || gotMsg != enMsg {
		t.Fatalf("dialog hook calls=%d title=%q msg=%q", calls, gotTitle, gotMsg)
	}

	t.Setenv("SCI_STATION_NO_STARTUP_DIALOG", "1")
	reportWindowsStartupError("en", errWebView2RuntimeMissing)
	if calls != 1 {
		t.Fatalf("SCI_STATION_NO_STARTUP_DIALOG=1 must suppress dialog, got calls=%d", calls)
	}
}

func TestWindowsAppearanceHelpersAndBrushRelease(t *testing.T) {
	if !resolveWindowsDarkMode("dark", false) {
		t.Fatal("dark appearance must resolve to dark")
	}
	if resolveWindowsDarkMode("light", true) {
		t.Fatal("light appearance must resolve to light")
	}
	if !resolveWindowsDarkMode("system", true) || resolveWindowsDarkMode("system", false) {
		t.Fatal("system appearance must follow OS dark mode")
	}

	s1 := encodeWindowsThemeState(true, false, true, 27, 29, 33)
	s2 := encodeWindowsThemeState(true, false, false, 27, 29, 33)
	s3 := encodeWindowsThemeState(false, true, false, 0, 0, 0)
	s4 := encodeWindowsThemeState(false, true, false, 255, 255, 255)
	if s1 == s2 || s1 == s3 || s2 == s3 || s3 == s4 || s1 == 0 {
		t.Fatalf("theme state encoding collided: %d %d %d %d", s1, s2, s3, s4)
	}

	if !isFatalWebView2Error(errWebView2RuntimeMissing) ||
		!isFatalWebView2Error(errors.New("error calling Webview2Loader: no webview2 found")) ||
		!isFatalWebView2Error(errors.New("error creating controller with 80004005: fail")) ||
		!isFatalWebView2Error(syscall.Errno(0x80004005)) ||
		isFatalWebView2Error(syscall.Errno(5)) ||
		isFatalWebView2Error(errors.New("failed to enumerate display monitors")) ||
		isFatalWebView2Error(nil) {
		t.Fatal("isFatalWebView2Error misclassified startup vs recoverable errors")
	}

	if !shouldSyncWindowsAppearanceMessage(wmSysColorChange, 0) ||
		!shouldSyncWindowsAppearanceMessage(wmThemeChanged, 0) ||
		!shouldSyncWindowsAppearanceMessage(wmSettingChange, spiSetHighContrast) ||
		shouldSyncWindowsAppearanceMessage(wmSettingChange, 0) ||
		shouldSyncWindowsAppearanceMessage(0x000F, 0) {
		t.Fatal("shouldSyncWindowsAppearanceMessage misclassified High Contrast / color messages")
	}

	dr, dg, db := windowsCanvasRGB(true)
	lr, lg, lb := windowsCanvasRGB(false)
	if dr != 29 || dg != 27 || db != 25 {
		t.Fatalf("dark canvas RGB = (%d,%d,%d), want (29,27,25)", dr, dg, db)
	}
	if lr != 247 || lg != 245 || lb != 240 {
		t.Fatalf("light canvas RGB = (%d,%d,%d), want (247,245,240)", lr, lg, lb)
	}

	origLight := windowsPersonalizeLightVal
	origHC := windowsHighContrastCheck
	origSysColor := windowsSysColorWindow
	t.Cleanup(func() {
		windowsPersonalizeLightVal = origLight
		windowsHighContrastCheck = origHC
		windowsSysColorWindow = origSysColor
	})
	windowsHighContrastCheck = func() bool { return false }
	windowsPersonalizeLightVal = func() (uint64, error) { return 0, nil }
	if !windowsSystemDarkMode() {
		t.Fatal("AppsUseLightTheme=0 should resolve to system dark mode")
	}
	windowsPersonalizeLightVal = func() (uint64, error) { return 1, nil }
	if windowsSystemDarkMode() {
		t.Fatal("AppsUseLightTheme=1 should resolve to system light mode")
	}
	windowsHighContrastCheck = func() bool { return true }
	windowsPersonalizeLightVal = func() (uint64, error) { return 0, nil }
	windowsSysColorWindow = func() uint32 { return 0x00102030 } // COLORREF BGR -> R=0x30, G=0x20, B=0x10
	if windowsSystemDarkMode() {
		t.Fatal("high contrast mode must disable dark mode override")
	}
	dark, hc, sysDark, r, g, b := resolveWindowsWindowAppearance("dark")
	if dark || !hc || sysDark || r != 0x30 || g != 0x20 || b != 0x10 {
		t.Fatalf("high contrast appearance = (%v,%v,%v,%02x,%02x,%02x), want (false,true,false,30,20,10)", dark, hc, sysDark, r, g, b)
	}

	// Zero HWND must be a safe no-op.
	if err := setWindowsWindowDarkTitleBar(0, true); err != nil {
		t.Fatalf("zero HWND should be a no-op, got %v", err)
	}

	// Replacing GDI solid brushes repeatedly must release previous handles without leaking.
	procCreateSolidBrush := windows.NewLazySystemDLL("gdi32.dll").NewProc("CreateSolidBrush")
	procGetGuiResources := windows.NewLazySystemDLL("user32.dll").NewProc("GetGuiResources")
	const grGDIObjects = 0
	currentProc, _ := windows.GetCurrentProcess()
	gdiCount := func() uint32 {
		n, _, _ := procGetGuiResources.Call(uintptr(currentProc), grGDIObjects)
		return uint32(n)
	}

	b1, _, _ := procCreateSolidBrush.Call(0x00211d1b)
	if b1 == 0 {
		t.Fatal("CreateSolidBrush failed")
	}
	before := gdiCount()
	// Identical handles must not be deleted.
	releaseReplacedClassBrush(b1, b1)
	if got := gdiCount(); got != before {
		t.Fatalf("identical brush handle changed GDI count: got %d want %d", got, before)
	}
	cur := b1
	// Warm up Windows' fixed per-process GDI brush lookaside cache, then verify
	// 128 more replacements retain zero additional GDI handles.
	for i := 0; i < 64; i++ {
		next, _, _ := procCreateSolidBrush.Call(uintptr(0x00101010 + i))
		if next == 0 {
			t.Fatal("CreateSolidBrush failed in warmup")
		}
		releaseReplacedClassBrush(cur, next)
		cur = next
	}
	steady := gdiCount()
	for i := 0; i < 128; i++ {
		next, _, _ := procCreateSolidBrush.Call(uintptr(0x00202020 + i))
		if next == 0 {
			t.Fatal("CreateSolidBrush failed in loop")
		}
		releaseReplacedClassBrush(cur, next)
		cur = next
	}
	afterLoop := gdiCount()
	_, _, _ = procDeleteObject.Call(cur)
	if afterLoop > steady || afterLoop > before+32 {
		t.Fatalf("replaced brush handles leaked across 128 updates: before=%d steady=%d after=%d", before, steady, afterLoop)
	}
}
