package desktop

import (
	"bytes"
	"encoding/json"
	"os/exec"
	"strings"
	"testing"
)

func TestWebViewMessageAllowed(t *testing.T) {
	const root = "http://127.0.0.1:18765"
	for _, tc := range []struct {
		name, workspace, sender, top string
		allowed                      bool
	}{
		{"workspace", root, root + "/lab?project=test#latest", root + "/lab?project=test#latest", true},
		{"welcome", root, root + "/welcome", root + "/welcome", true},
		{"foreign sender", root, "https://example.org/lab", root + "/lab", false},
		{"foreign top", root, root + "/lab", "https://example.org/lab", false},
		{"different frame URL", root, root + "/studio", root + "/lab", false},
		{"other workspace", root, "http://127.0.0.1:18766/lab", "http://127.0.0.1:18766/lab", false},
		{"missing native source", root, "", "", false},
		{"userinfo", root, "http://u@127.0.0.1:18765/lab", "http://u@127.0.0.1:18765/lab", false},
		{"unrecognized route", root, root + "/api/health", root + "/api/health", false},
		{"escaped path", root, root + "/%6cab", root + "/%6cab", false},
		{"foreign workspace", "https://example.org", "https://example.org/lab", "https://example.org/lab", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := webViewMessageAllowed(tc.workspace, tc.sender, tc.top); got != tc.allowed {
				t.Fatalf("allowed = %v, want %v", got, tc.allowed)
			}
		})
	}
}

func TestWebViewDocumentHandshake(t *testing.T) {
	const origin = "http://127.0.0.1:18765"
	const page = origin + "/studio"
	workspace := &workspaceInstance{address: origin, dir: "fixture", api: &apiServer{
		desktop: true, minerCreds: newMinerCredentials(nil),
	}}
	var bridge webViewDocument
	readyCount := 0
	ready := func() { readyCount++ }
	var scripts []string
	execute := func(script string) { scripts = append(scripts, script) }
	message := func(value string) { bridge.handle(workspace, value, page, page, ready, execute) }
	message(challengeReply)
	bridge.handle(workspace, windowReadyMessage, page, origin+"/lab", ready, execute)
	bridge.execute(workspace, "menuCommand()", execute)
	if readyCount != 0 || len(scripts) != 0 {
		t.Fatal("unverified page initialized the window")
	}
	message(windowReadyMessage)
	stale := bridge.challenge
	message(windowReadyMessage)
	if bridge.challenge == "" || stale == bridge.challenge || readyCount != 1 || len(scripts) != 2 {
		t.Fatal("each document needs a fresh challenge; runtime should start once")
	}
	probe := scripts[1]
	if strings.Contains(probe, workspace.api.minerCreds.proof) || workspace.api.cliEdits.windowProof != "" {
		t.Fatal("the challenge issued a capability before the response")
	}
	scripts = nil
	message(challengeReply + stale)
	message(challengeReply + "invalid")
	bridge.handle(&workspaceInstance{address: origin}, challengeReply+bridge.challenge, page, page, ready, execute)
	bridge.handle(workspace, challengeReply+bridge.challenge, origin+"/lab", page, ready, execute)
	if len(scripts) != 0 || workspace.api.cliEdits.windowProof != "" {
		t.Fatal("invalid, superseded or other-workspace response issued capabilities")
	}
	reply := challengeReply + bridge.challenge
	message(reply)
	message(reply)
	if len(scripts) != 2 || workspace.api.cliEdits.windowProof == "" {
		t.Fatal("expected credential and CLI delivery once per confirmed main document")
	}
	capabilities := append([]string(nil), scripts...)
	bridge.execute(workspace, "window.menuTest=true;", execute)
	menu := scripts[2]
	bridge.execute(&workspaceInstance{address: origin}, "wrongWindow()", execute)
	if len(scripts) != 3 {
		t.Fatal("replaced workspace executed a menu command")
	}

	// Execute the actual generated scripts and the embedded bootstrap in fresh
	// JS contexts. Native URL checks above cannot cover navigation after ExecJS.
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node.js is required to evaluate the document guards")
	}
	input, err := json.Marshal(map[string]any{"probe": probe, "reply": reply,
		"capabilities": capabilities, "menu": menu, "page": page})
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(node, "testdata/webview-document.cjs")
	cmd.Stdin = bytes.NewReader(input)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("document-bound execution: %v\n%s", err, output)
	}
}
