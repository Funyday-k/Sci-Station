//go:build windows && !nogui

package desktop

import "golang.org/x/sys/windows"

func preferredSystemLanguage() string {
	langs, err := windows.GetUserPreferredUILanguages(windows.MUI_LANGUAGE_NAME)
	if err != nil || len(langs) == 0 || langs[0] == "" {
		return "en"
	}
	return langs[0]
}
