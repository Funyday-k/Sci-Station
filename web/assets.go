// Package web provides the embedded workstation interface.
package web

import "embed"

// Assets contains the templates and files served under /static/ and /app/.
//
//go:embed static/* app/*
var Assets embed.FS

// ReadAsset serves the rootless window's theme, components, and chooser styles as one sheet.
func ReadAsset(name string) ([]byte, error) {
	if name != "static/workspace-welcome.css" {
		return Assets.ReadFile(name)
	}
	var css []byte
	for _, asset := range []string{"static/tokens.css", "static/components.css", "static/workspace-setup.css"} {
		contents, err := Assets.ReadFile(asset)
		if err != nil {
			return nil, err
		}
		if len(css) > 0 {
			css = append(css, '\n')
		}
		css = append(css, contents...)
	}
	return css, nil
}
