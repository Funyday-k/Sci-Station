package meeting

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"scistation.local/desktop/internal/deliberation"
)

func TestRoundFileAccessIsReadOnly(t *testing.T) {
	for _, preset := range []string{"work", "review"} {
		t.Run(preset, func(t *testing.T) {
			var calls int
			engine, project := engine(t, func(ctx context.Context, _, _, prompt, _ string) (string, error) {
				calls++
				switch calls {
				case 1:
					if strings.Contains(deliberation.InstructionsFrom(ctx), `{"action":"write"`) || strings.Contains(prompt, `"allow_edits"`) {
						t.Error("round advertised the retired write capability")
					}
					return `{"action":"read","path":"test.md"}`, nil
				case 2:
					return `{"action":"write","path":"test.md","text":"changed"}`, nil
				default:
					if !strings.Contains(prompt, modelFileEditUnavailable) {
						t.Error("write rejection was not reported to the model")
					}
					return say("complete"), nil
				}
			})
			s, err := createTestMeeting(engine, "Round permission", project, "codex/main")
			if err != nil {
				t.Fatal(err)
			}
			if _, err = engine.StartRound(s.ID, "", "", 0, RoundOptions{Preset: preset}); err != nil {
				t.Fatal(err)
			}
			final := settled(t, engine, s.ID)
			if final.Status != "ready" {
				t.Fatalf("unexpected persisted round: %+v", final.Rounds[0])
			}
			encoded, err := json.Marshal(final.Rounds[0].Settings)
			if err != nil || strings.Contains(string(encoded), `"allow_edits"`) {
				t.Fatalf("round settings contain the retired write capability: %s, %v", encoded, err)
			}
			text, err := os.ReadFile(filepath.Join(project, "test.md"))
			if !os.IsNotExist(err) || len(final.Operations) != 0 {
				t.Fatalf("read-only round touched the file or write journal: %q, %v", text, err)
			}
		})
	}
}
