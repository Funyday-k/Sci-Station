package desktop

import (
	"strings"
	"testing"
)

func TestCoreWebView2InjectsMainFrameOnly(t *testing.T) {
	methods := []string{
		"QueryInterface", "AddRef", "Release",
		"GetSettings", "GetSource", "Navigate", "NavigateToString",
		"AddNavigationStarting", "RemoveNavigationStarting",
		"AddContentLoading", "RemoveContentLoading",
		"AddSourceChanged", "RemoveSourceChanged",
		"AddHistoryChanged", "RemoveHistoryChanged",
		"AddNavigationCompleted", "RemoveNavigationCompleted",
		"AddFrameNavigationStarting", "RemoveFrameNavigationStarting",
		"AddFrameNavigationCompleted", "RemoveFrameNavigationCompleted",
		"AddScriptDialogOpening", "RemoveScriptDialogOpening",
		"AddPermissionRequested", "RemovePermissionRequested",
		"AddProcessFailed", "RemoveProcessFailed",
		"AddScriptToExecuteOnDocumentCreated", "RemoveScriptToExecuteOnDocumentCreated",
		"ExecuteScript",
	}
	if methods[webViewSourceSlot] != "GetSource" || methods[webViewMainFrameScriptSlot] != "ExecuteScript" {
		t.Fatalf("main-frame slots drifted: source=%s script=%s", methods[webViewSourceSlot], methods[webViewMainFrameScriptSlot])
	}
	if methods[webViewDocumentCreatedSlot] == "ExecuteScript" || webViewDocumentCreatedSlot == webViewMainFrameScriptSlot {
		t.Fatal("capability injection must not use AddScriptToExecuteOnDocumentCreated")
	}
}

func TestWailsWindowsQuestionButtons(t *testing.T) {
	confirm, cancel := wailsWindowsQuestionButtons()
	if confirm != "Yes" || cancel != "No" {
		t.Fatalf("Wails MB_YESNO callbacks require Yes/No labels, got %q %q", confirm, cancel)
	}
}

func TestAuthorizeWorkstationInjection(t *testing.T) {
	const (
		session = "http://127.0.0.1:18765"
		secret  = `window.sciStationCredentialSession="secret-bearer"`
	)
	guarded, ok := authorizeWorkstationInjection(session, secret, session+"/lab", true, true)
	if !ok || !strings.Contains(guarded, "secret-bearer") || !strings.HasPrefix(guarded, "(()=>{if(window.top!==window||") {
		t.Fatalf("authorized main frame = %v %s", ok, guarded)
	}
	if !strings.Contains(guarded, `"/research"`) || !strings.Contains(guarded, `"/welcome"`) {
		t.Fatalf("guard missing workstation paths: %s", guarded)
	}
	rejected := []struct {
		name      string
		address   string
		loaded    string
		mainFrame bool
		succeeded bool
	}{
		{"foreign origin", session, "https://evil.example/lab", true, true},
		{"other loopback port", session, "http://127.0.0.1:9999/lab", true, true},
		{"localhost alias", session, "http://localhost:18765/lab", true, true},
		{"userinfo document", session, "http://user:pw@127.0.0.1:18765/lab", true, true},
		{"userinfo session", "http://user:pw@127.0.0.1:18765", session + "/lab", true, true},
		{"https session", "https://127.0.0.1:18765", "https://127.0.0.1:18765/lab", true, true},
		{"child frame", session, session + "/lab", false, true},
		{"failed navigation", session, session + "/lab", true, false},
		{"blank document", session, "about:blank", true, true},
	}
	for _, tc := range rejected {
		t.Run(tc.name, func(t *testing.T) {
			got, allowed := authorizeWorkstationInjection(tc.address, secret, tc.loaded, tc.mainFrame, tc.succeeded)
			if allowed || got != "" || strings.Contains(got, "secret-bearer") {
				t.Fatalf("delivered %v %q", allowed, got)
			}
		})
	}
}
