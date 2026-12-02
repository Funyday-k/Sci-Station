// Package web provides the embedded workstation interface.
package web

import "embed"

// Assets contains the templates and files served under /static/.
//
//go:embed static/*
var Assets embed.FS

// ReadAsset combines the shared theme and chooser styles for the rootless window.
func ReadAsset(name string) ([]byte, error) {
	if name != "static/workspace-welcome.css" {
		return Assets.ReadFile(name)
	}
	tokens, err := Assets.ReadFile("static/tokens.css")
	if err != nil {
		return nil, err
	}
	setup, err := Assets.ReadFile("static/workspace-setup.css")
	if err != nil {
		return nil, err
	}
	return append(append(tokens, '\n'), setup...), nil
}
