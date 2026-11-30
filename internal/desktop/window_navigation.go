package desktop

import (
	"encoding/json"
	"maps"
	"net/url"
	"slices"
)

// ICoreWebView2 vtable slots from the WebView2 IDL, after IUnknown.
// ExecuteScript runs in the top-level document. AddScriptToExecuteOnDocumentCreated
// runs in every frame of every later document, so capability injection must not use it.
const (
	webViewSourceSlot          = 4
	webViewDocumentCreatedSlot = 27
	webViewMainFrameScriptSlot = 29
)

// Wails compares Windows MessageBox results with these exact labels.
func wailsWindowsQuestionButtons() (confirm, cancel string) {
	return "Yes", "No"
}

func workstationScript(address, script string) (origin, guarded string, ok bool) {
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.User != nil {
		return "", "", false
	}
	origin = u.Scheme + "://" + u.Host
	encoded, _ := json.Marshal(origin)
	paths, _ := json.Marshal(append(slices.Sorted(maps.Keys(workspaceSurfaces)), "/", "/welcome"))
	// Recheck in the evaluated document in case it navigates between scheduling
	// and execution. Sensitive capability scripts also enforce their own route.
	guarded = `(()=>{if(window.top!==window||location.origin!==` + string(encoded) + `||!` + string(paths) + `.includes(location.pathname))return;` + script + `})()`
	return origin, guarded, true
}

func loadedDocumentAllowed(loadedURL, origin string) bool {
	current, err := url.Parse(loadedURL)
	trusted, trustedErr := url.Parse(origin)
	if err != nil || trustedErr != nil || trusted.Scheme != "http" || trusted.Hostname() != "127.0.0.1" || trusted.Port() == "" || trusted.User != nil {
		return false
	}
	return current.Scheme == "http" && current.Hostname() == trusted.Hostname() && current.Port() == trusted.Port() && current.User == nil
}

// authorizeWorkstationInjection delivers a capability script only when the
// navigation that just finished is the session's loopback origin and the
// target is that window's main frame. A foreign document receives nothing.
func authorizeWorkstationInjection(address, script, loadedURL string, mainFrame, succeeded bool) (string, bool) {
	if !succeeded || !mainFrame {
		return "", false
	}
	origin, guarded, ok := workstationScript(address, script)
	if !ok || !loadedDocumentAllowed(loadedURL, origin) {
		return "", false
	}
	return guarded, true
}
