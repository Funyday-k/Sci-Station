package desktop

import (
	"runtime"

	"scistation.local/desktop"
)

type settingsAbout struct {
	Version, Build, Platform string
	Healthy                  bool
	AppleIntegrations        bool
}

func (a *apiServer) settingsAbout() settingsAbout {
	version, build := scistation.BuildInfo()
	osName := runtime.GOOS
	switch osName {
	case "darwin":
		osName = "macOS"
	case "windows":
		osName = "Windows"
	case "linux":
		osName = "Linux"
	}
	renderer := "Browser (HTTP)"
	if a.desktop && nativeDesktopRenderer != "" {
		renderer = nativeDesktopRenderer
	}
	return settingsAbout{
		Version:           version,
		Build:             build,
		Platform:          osName + " · " + runtime.GOARCH + " · " + renderer,
		Healthy:           a.prefs != nil && a.research != nil && a.pluginErr == nil,
		AppleIntegrations: a.desktop && appleIntegrationsSupported,
	}
}
