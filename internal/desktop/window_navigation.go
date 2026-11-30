package desktop

import (
	"encoding/json"
	"maps"
	"net/url"
	"slices"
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

// WebView2 supplies both URLs from its native WebMessageReceived event.
// The sender and top-level document must identify the same workstation route.
func webViewMessageAllowed(address, sender, top string) bool {
	if sender == "" || sender != top {
		return false
	}
	trusted, err := url.Parse(address)
	if err != nil || trusted.Scheme != "http" || trusted.Hostname() != "127.0.0.1" || trusted.Port() == "" || trusted.User != nil {
		return false
	}
	u, err := url.Parse(sender)
	if err != nil || u.Scheme != trusted.Scheme || u.Host != trusted.Host || u.User != nil || u.RawPath != "" {
		return false
	}
	_, known := workspaceSurfaces[u.Path]
	return known || u.Path == "/" || u.Path == "/welcome"
}

func (current *workspaceInstance) deliverWindowCapabilities(evaluate func(string)) {
	if current == nil || current.dir == "" || current.api == nil {
		return
	}
	if script := current.api.cliEditWindowScript(current.address); script != "" {
		evaluate(script)
	}
	if script := current.api.desktopCredentialSessionScript(current.address); script != "" {
		evaluate(script)
	}
}
