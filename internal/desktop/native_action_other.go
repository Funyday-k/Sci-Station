//go:build !windows

package desktop

import "context"

func openWindowsPath(context.Context, string, bool) error { return errNativeUnsupported }
func openWindowsText(string) error                        { return errNativeUnsupported }
func startWindowsProgram(string) error                    { return errNativeUnsupported }
func findMagpieWindows() magpieDesktop                    { return magpieDesktop{} }
