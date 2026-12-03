//go:build windows

package desktop

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	webView2ClientStatePrefix = `Software\Microsoft\EdgeUpdate\ClientState\`
	webView2DownloadURL       = "https://developer.microsoft.com/microsoft-edge/webview2/"

	dwmwaUseImmersiveDarkModeLegacy = 19
	dwmwaUseImmersiveDarkMode       = 20
	spiGetHighContrast              = 0x0042
	spiSetHighContrast              = 0x0043
	hcfHighContrastOn               = 0x00000001
	wmSysColorChange                = 0x0015
	wmSettingChange                 = 0x001A
	wmThemeChanged                  = 0x031A
	colorWindow                     = 5
	gclpHbrBackground               = -10
	gdiObjBrush                     = 2
)

// Matches Wails v3 internal/webview2/webviewloader channel order and minimum
// compatible Evergreen runtime version (86.0.616.0).
var (
	errWebView2RuntimeMissing = errors.New("Microsoft Edge WebView2 Evergreen Runtime is not installed")

	webView2ChannelGUIDs = []string{
		"{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}", // Evergreen WebView2 Runtime
		"{2CD8A007-E189-409D-A2C8-9AF4EF3C72AA}", // Edge Beta
		"{0D50BFEC-CD6A-4F9A-964C-C7416E3ACB10}", // Edge Dev
		"{65C35B14-6C1D-4122-AC46-7148CC9D6497}", // Edge Canary
	}
	webView2MinVersion = [4]uint32{86, 0, 616, 0}

	dwmapiDLL                  = windows.NewLazySystemDLL("dwmapi.dll")
	user32DLL                  = windows.NewLazySystemDLL("user32.dll")
	gdi32DLL                   = windows.NewLazySystemDLL("gdi32.dll")
	procDwmSetWindowAttribute  = dwmapiDLL.NewProc("DwmSetWindowAttribute")
	procSystemParametersInfoW  = user32DLL.NewProc("SystemParametersInfoW")
	procGetClassLongPtrW       = user32DLL.NewProc("GetClassLongPtrW")
	procGetMenu                = user32DLL.NewProc("GetMenu")
	procGetSysColor            = user32DLL.NewProc("GetSysColor")
	procCreateSolidBrush       = gdi32DLL.NewProc("CreateSolidBrush")
	procGetObjectType          = gdi32DLL.NewProc("GetObjectType")
	procDeleteObject           = gdi32DLL.NewProc("DeleteObject")
	windowsWebView2ClientState = readWindowsWebView2ClientState
	windowsWebView2FileExists  = regularWindowsFileExists
	windowsPersonalizeLightVal = readWindowsAppsUseLightTheme
	windowsHighContrastCheck   = queryWindowsHighContrast
	windowsSysColorWindow      = queryWindowsSysColorWindow
	showWindowsErrorDialog     = showWindowsErrorDialogNative
)

func readWindowsWebView2ClientState(root registry.Key, subkey string) (string, error) {
	key, err := registry.OpenKey(root, subkey, registry.QUERY_VALUE|registry.WOW64_32KEY)
	if err != nil {
		return "", err
	}
	defer key.Close()
	value, _, err := key.GetStringValue("EBWebView")
	return value, err
}

func regularWindowsFileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}

func webView2ArchDir(goarch string) (string, bool) {
	switch goarch {
	case "amd64":
		return "x64", true
	case "arm64":
		return "arm64", true
	case "386":
		return "x86", true
	default:
		return "", false
	}
}

func parseWebView2Version(raw string) ([4]uint32, bool) {
	var parsed [4]uint32
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return parsed, false
	}
	if idx := strings.IndexByte(trimmed, ' '); idx > 0 {
		trimmed = trimmed[:idx]
	}
	parts := strings.Split(trimmed, ".")
	if len(parts) < 1 || len(parts) > 4 {
		return parsed, false
	}
	for i, part := range parts {
		if part == "" {
			return parsed, false
		}
		for j := 0; j < len(part); j++ {
			if part[j] < '0' || part[j] > '9' {
				return parsed, false
			}
		}
		n, err := strconv.ParseUint(part, 10, 32)
		if err != nil {
			return parsed, false
		}
		parsed[i] = uint32(n)
	}
	return parsed, true
}

func isCompatibleWebView2Version(raw string) bool {
	parsed, ok := parseWebView2Version(raw)
	if !ok {
		return false
	}
	for i := 0; i < 4; i++ {
		if parsed[i] != webView2MinVersion[i] {
			return parsed[i] > webView2MinVersion[i]
		}
	}
	return true
}

// hasWebView2Runtime checks the same ClientState\EBWebView registry locations,
// minimum compatible version (86.0.616.0), and architecture-specific
// EmbeddedBrowserWebView.dll that the pinned Wails WebView2 loader resolves.
// Wails clears WEBVIEW2_BROWSER_EXECUTABLE_FOLDER during package init, so env
// overrides are intentionally not treated as satisfying preflight.
func hasWebView2Runtime() bool {
	return hasWebView2RuntimeForArch(runtime.GOARCH)
}

func hasWebView2RuntimeForArch(goarch string) bool {
	arch, ok := webView2ArchDir(goarch)
	if !ok {
		return false
	}
	for _, guid := range webView2ChannelGUIDs {
		subkey := webView2ClientStatePrefix + guid
		for _, root := range []registry.Key{registry.LOCAL_MACHINE, registry.CURRENT_USER} {
			folder, err := windowsWebView2ClientState(root, subkey)
			if err != nil {
				continue
			}
			folder = strings.TrimSpace(folder)
			if folder == "" || !filepath.IsAbs(folder) {
				continue
			}
			if !isCompatibleWebView2Version(filepath.Base(folder)) {
				continue
			}
			dllPath := filepath.Join(folder, "EBWebView", arch, "EmbeddedBrowserWebView.dll")
			if windowsWebView2FileExists(dllPath) {
				return true
			}
		}
	}
	return false
}

func windowsStartupErrorCopy(language string, err error) (title, message string) {
	if errors.Is(err, errWebView2RuntimeMissing) {
		if language == "zh-Hans" {
			return "Sci-Station 需要 Microsoft Edge WebView2 运行时",
				"未检测到可用的 Microsoft Edge WebView2 Evergreen 运行时，Sci-Station 无法打开桌面窗口。\n\n" +
					"请安装 Microsoft Edge WebView2 运行时后重试：\n" + webView2DownloadURL
		}
		return "Sci-Station Requires Microsoft Edge WebView2 Runtime",
			"A usable Microsoft Edge WebView2 Evergreen Runtime was not found, so Sci-Station cannot open its desktop window.\n\n" +
				"Install the Microsoft Edge WebView2 Runtime and try again:\n" + webView2DownloadURL
	}
	detail := ""
	if err != nil {
		detail = err.Error()
	}
	if language == "zh-Hans" {
		return "无法启动 Sci-Station", fmt.Sprintf("Sci-Station 桌面端启动失败：\n\n%s", detail)
	}
	return "Unable to Start Sci-Station", fmt.Sprintf("Sci-Station could not start its desktop window:\n\n%s", detail)
}

func reportWindowsStartupError(language string, err error) {
	if err == nil || os.Getenv("SCI_STATION_NO_STARTUP_DIALOG") == "1" {
		return
	}
	title, message := windowsStartupErrorCopy(language, err)
	showWindowsErrorDialog(title, message)
}

func showWindowsErrorDialogNative(title, message string) {
	titlePtr, err := windows.UTF16PtrFromString(title)
	if err != nil {
		return
	}
	msgPtr, err := windows.UTF16PtrFromString(message)
	if err != nil {
		return
	}
	_, _ = windows.MessageBox(0, msgPtr, titlePtr, windows.MB_OK|windows.MB_ICONERROR|windows.MB_SETFOREGROUND)
}

func isFatalWebView2Error(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, errWebView2RuntimeMissing) {
		return true
	}
	var errno syscall.Errno
	if errors.As(err, &errno) && int32(errno) < 0 {
		return true
	}
	lower := strings.ToLower(err.Error())
	for _, marker := range []string{
		"webview2",
		"embeddedbrowserwebview",
		"error creating controller",
		"browser path '",
	} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}

type windowsHostErrorSource int

const (
	windowsHostErrorUnknown windowsHostErrorSource = iota
	windowsHostErrorFatalChromium
	windowsHostErrorRecoverableApp
)

func classifyWindowsHostErrorStack() windowsHostErrorSource {
	var pcs [32]uintptr
	n := runtime.Callers(2, pcs[:])
	frames := runtime.CallersFrames(pcs[:n])
	sawRecoverable := false
	for {
		frame, more := frames.Next()
		if strings.Contains(frame.Function, "internal/webview2/pkg/edge.(*Chromium).errorCallback") ||
			strings.Contains(frame.Function, "pkg/application.(*App).handleFatalError") {
			return windowsHostErrorFatalChromium
		}
		if strings.Contains(frame.Function, "pkg/application.(*App).handleError") {
			sawRecoverable = true
		}
		if !more {
			break
		}
	}
	if sawRecoverable {
		return windowsHostErrorRecoverableApp
	}
	return windowsHostErrorUnknown
}

func shouldSyncWindowsAppearanceMessage(msg uint32, wParam uintptr) bool {
	switch msg {
	case wmSysColorChange, wmThemeChanged:
		return true
	case wmSettingChange:
		return wParam == spiSetHighContrast
	default:
		return false
	}
}

func resolveWindowsDarkMode(appearance string, systemDark bool) bool {
	switch appearance {
	case "dark":
		return true
	case "light":
		return false
	default:
		return systemDark
	}
}

func encodeWindowsThemeState(dark, highContrast, systemDark bool, r, g, b uint8) uint32 {
	state := uint32(1) // bit 0 marks initialized
	if dark {
		state |= 1 << 1
	}
	if highContrast {
		state |= 1 << 2
	}
	if systemDark {
		state |= 1 << 3
	}
	state |= uint32(r) << 8
	state |= uint32(g) << 16
	state |= uint32(b) << 24
	return state
}

func windowsCanvasRGB(dark bool) (r, g, b uint8) {
	if dark {
		// Matches :root[data-theme="dark"] --palette-canvas (#1b1d21) in web/static/tokens.css.
		return 27, 29, 33
	}
	// Matches :root --palette-canvas (#f7f7f8) in web/static/tokens.css.
	return 247, 247, 248
}

func queryWindowsSysColorWindow() uint32 {
	ref, _, _ := procGetSysColor.Call(colorWindow)
	return uint32(ref)
}

func windowsSystemWindowRGB() (r, g, b uint8) {
	ref := windowsSysColorWindow()
	return uint8(ref & 0xFF), uint8((ref >> 8) & 0xFF), uint8((ref >> 16) & 0xFF)
}

func resolveWindowsWindowAppearance(appearance string) (dark, highContrast, systemDark bool, r, g, b uint8) {
	highContrast = windowsHighContrastCheck()
	if highContrast {
		r, g, b = windowsSystemWindowRGB()
		return false, true, false, r, g, b
	}
	systemDark = windowsSystemDarkMode()
	dark = resolveWindowsDarkMode(appearance, systemDark)
	r, g, b = windowsCanvasRGB(dark)
	return dark, false, systemDark, r, g, b
}

type windowsHighContrastInfo struct {
	cbSize            uint32
	dwFlags           uint32
	lpszDefaultScheme *uint16
}

func queryWindowsHighContrast() bool {
	var hc windowsHighContrastInfo
	hc.cbSize = uint32(unsafe.Sizeof(hc))
	ok, _, _ := procSystemParametersInfoW.Call(
		spiGetHighContrast,
		uintptr(hc.cbSize),
		uintptr(unsafe.Pointer(&hc)),
		0,
	)
	return ok != 0 && hc.dwFlags&hcfHighContrastOn != 0
}

func readWindowsAppsUseLightTheme() (uint64, error) {
	key, err := registry.OpenKey(
		registry.CURRENT_USER,
		`SOFTWARE\Microsoft\Windows\CurrentVersion\Themes\Personalize`,
		registry.QUERY_VALUE,
	)
	if err != nil {
		return 1, err
	}
	defer key.Close()
	value, _, err := key.GetIntegerValue("AppsUseLightTheme")
	return value, err
}

func windowsSystemDarkMode() bool {
	if windowsHighContrastCheck() {
		return false
	}
	value, err := windowsPersonalizeLightVal()
	return err == nil && value == 0
}

func getWindowsMenu(hwnd uintptr) uintptr {
	if hwnd == 0 {
		return 0
	}
	hmenu, _, _ := procGetMenu.Call(hwnd)
	return hmenu
}

func createWindowsSolidBrush(r, g, b uint8) uintptr {
	col := uint32(r) | uint32(g)<<8 | uint32(b)<<16
	brush, _, _ := procCreateSolidBrush.Call(uintptr(col))
	return brush
}

func deleteWindowsGDIObject(handle uintptr) {
	if handle != 0 {
		_, _, _ = procDeleteObject.Call(handle)
	}
}

func getWindowsClassBrush(hwnd uintptr) uintptr {
	if hwnd == 0 {
		return 0
	}
	index := int32(gclpHbrBackground)
	brush, _, _ := procGetClassLongPtrW.Call(hwnd, uintptr(index))
	return brush
}

func releaseReplacedClassBrush(prev, next uintptr) {
	if prev == 0 || prev == next {
		return
	}
	objType, _, _ := procGetObjectType.Call(prev)
	if objType == gdiObjBrush {
		_, _, _ = procDeleteObject.Call(prev)
	}
}

func replaceWindowsBackgroundBrush(hwnd uintptr, apply func()) {
	prev := getWindowsClassBrush(hwnd)
	apply()
	next := getWindowsClassBrush(hwnd)
	releaseReplacedClassBrush(prev, next)
}

func setWindowsWindowDarkTitleBar(hwnd uintptr, dark bool) error {
	if hwnd == 0 {
		return nil
	}
	var value int32
	if dark {
		value = 1
	}
	hr, _, _ := procDwmSetWindowAttribute.Call(
		hwnd,
		dwmwaUseImmersiveDarkMode,
		uintptr(unsafe.Pointer(&value)),
		unsafe.Sizeof(value),
	)
	if hr == 0 {
		return nil
	}
	hr, _, _ = procDwmSetWindowAttribute.Call(
		hwnd,
		dwmwaUseImmersiveDarkModeLegacy,
		uintptr(unsafe.Pointer(&value)),
		unsafe.Sizeof(value),
	)
	if hr == 0 {
		return nil
	}
	return fmt.Errorf("DwmSetWindowAttribute failed: 0x%08x", uint32(hr))
}
