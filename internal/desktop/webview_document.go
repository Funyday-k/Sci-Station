package desktop

import (
	"crypto/rand"
	"encoding/json"
	"net/url"
	"strings"
)

const (
	windowReadyMessage = "scistation:window-ready"
	challengeReply     = "scistation:window-document:"
)

// Accessed serially on the Windows UI thread. The challenge is delivered
// through top-level ExecJS and lives only on that particular DOM document.
type webViewDocument struct {
	workspace    *workspaceInstance
	challenge    string
	path         string // Set only after native confirmation.
	runtimeReady bool
}

func (d *webViewDocument) handle(current *workspaceInstance, message, sender, top string, ready func(), exec func(string)) {
	if current == nil || !webViewMessageAllowed(current.address, sender, top) {
		return
	}
	switch {
	case message == windowReadyMessage:
		if !d.runtimeReady {
			ready()
			d.runtimeReady = true
		}
		d.workspace, d.challenge, d.path = current, rand.Text(), ""
		nonce, _ := json.Marshal(d.challenge)
		// A delayed ready message may probe the next document. That document
		// must itself acknowledge a fresh challenge from its own native source.
		probe := `const binding=document.sciStationWebView;if(!binding)return;binding.challenge=` + string(nonce) +
			`;window.chrome.webview.postMessage("` + challengeReply + `"+binding.challenge);`
		_, guarded, ok := workstationScript(current.address, probe)
		if ok {
			exec(guarded)
		}
	case strings.HasPrefix(message, challengeReply):
		if d.workspace != current || d.challenge == "" || d.path != "" || message != challengeReply+d.challenge {
			return
		}
		source, _ := url.Parse(sender) // Validated by webViewMessageAllowed above.
		d.path = source.Path
		current.deliverWindowCapabilities(func(script string) { d.execute(current, script, exec) })
	}
}

func (d *webViewDocument) execute(current *workspaceInstance, script string, exec func(string)) {
	if d.workspace != current || d.path == "" {
		return
	}
	origin, _ := json.Marshal(current.address)
	nonce, _ := json.Marshal(d.challenge)
	path, _ := json.Marshal(d.path)
	// Navigation can happen after the native checks, even to the same URL.
	// Compare the exact trusted location before accessing a document property.
	exec(`(()=>{"use strict";if(window.top!==window||location.origin!==` + string(origin) +
		`||location.username||location.password||location.pathname!==` + string(path) +
		`||document.sciStationWebView?.challenge!==` + string(nonce) + `)return;` + script + `})()`)
}
