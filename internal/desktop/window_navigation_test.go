package desktop

import "testing"

func TestWailsWindowsQuestionButtons(t *testing.T) {
	confirm, cancel := wailsWindowsQuestionButtons()
	if confirm != "Yes" || cancel != "No" {
		t.Fatalf("Wails MB_YESNO callbacks require Yes/No labels, got %q %q", confirm, cancel)
	}
}
