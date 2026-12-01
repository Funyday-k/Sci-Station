//go:build !windows

package desktop

func defaultSystemPython() (string, error) {
	return "/usr/bin/python3", nil
}
