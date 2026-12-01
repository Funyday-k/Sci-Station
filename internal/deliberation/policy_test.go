package deliberation

import (
	"context"
	"strings"
	"testing"
)

func TestResolvePresetsAndPhases(t *testing.T) {
	cases := []struct {
		name        string
		preset      string
		phase       string
		wantPreset  string
		wantPhase   string
		wantIndep   bool
		wantSynth   bool
		expectError bool
	}{
		{name: "empty defaults to work", wantPreset: "work", wantPhase: "work"},
		{name: "explicit work", preset: "work", phase: "work", wantPreset: "work", wantPhase: "work"},
		{name: "review default phase", preset: "review", wantPreset: "review", wantPhase: "proposal", wantIndep: true},
		{name: "review challenge", preset: "review", phase: "challenge", wantPreset: "review", wantPhase: "challenge", wantIndep: true},
		{name: "review synthesis", preset: "review", phase: "synthesis", wantPreset: "review", wantPhase: "synthesis", wantIndep: true, wantSynth: true},
		{name: "prioritize default phase", preset: "prioritize", wantPreset: "prioritize", wantPhase: "proposal", wantIndep: true},
		{name: "forum synthesis", preset: "forum", phase: "synthesis", wantPreset: "forum", wantPhase: "synthesis", wantIndep: true, wantSynth: true},
		{name: "work rejects proposal", preset: "work", phase: "proposal", expectError: true},
		{name: "review rejects work phase", preset: "review", phase: "work", expectError: true},
		{name: "unknown preset", preset: "debate", phase: "proposal", expectError: true},
		{name: "unknown phase", preset: "forum", phase: "vote", expectError: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			plan, err := Resolve(tc.preset, tc.phase)
			if tc.expectError {
				if err == nil {
					t.Fatalf("expected error for Resolve(%q, %q), got %+v", tc.preset, tc.phase, plan)
				}
				return
			}
			if err != nil {
				t.Fatalf("Resolve(%q, %q) unexpected error: %v", tc.preset, tc.phase, err)
			}
			if plan.Preset != tc.wantPreset || plan.Phase != tc.wantPhase {
				t.Fatalf("got %+v, want %s/%s", plan, tc.wantPreset, tc.wantPhase)
			}
			if plan.Independent() != tc.wantIndep {
				t.Fatalf("Independent() = %v, want %v", plan.Independent(), tc.wantIndep)
			}
			if plan.Synthesis() != tc.wantSynth {
				t.Fatalf("Synthesis() = %v, want %v", plan.Synthesis(), tc.wantSynth)
			}
			if plan.Label() == "" || plan.PhaseLabel() == "" {
				t.Fatalf("empty labels for %+v", plan)
			}
			rules := plan.Instructions()
			if !strings.Contains(rules, shared) {
				t.Fatalf("Instructions() missing shared policy")
			}
			hasReadOnlyNote := strings.Contains(rules, "read-only discussion round")
			if hasReadOnlyNote != tc.wantIndep {
				t.Fatalf("read-only note = %v, want %v", hasReadOnlyNote, tc.wantIndep)
			}
		})
	}
}

func TestCatalogMatchesPlanDefinitions(t *testing.T) {
	catalog := Catalog()
	wantOrder := []string{"work", "review", "prioritize", "forum"}
	if len(catalog) != len(wantOrder) {
		t.Fatalf("len(Catalog()) = %d, want %d", len(catalog), len(wantOrder))
	}
	for i, preset := range catalog {
		if preset.ID != wantOrder[i] {
			t.Fatalf("catalog[%d].ID = %q, want %q", i, preset.ID, wantOrder[i])
		}
		if preset.Label == "" {
			t.Fatalf("preset %q missing label", preset.ID)
		}
		expectedPhases := []string{"proposal", "challenge", "synthesis"}
		if preset.ID == "work" {
			expectedPhases = []string{"work"}
		}
		if len(preset.Phases) != len(expectedPhases) {
			t.Fatalf("preset %q phase count = %d, want %d", preset.ID, len(preset.Phases), len(expectedPhases))
		}
		for j, phase := range preset.Phases {
			if phase.ID != expectedPhases[j] {
				t.Fatalf("preset %q phase[%d] = %q, want %q", preset.ID, j, phase.ID, expectedPhases[j])
			}
			plan, err := Resolve(preset.ID, phase.ID)
			if err != nil {
				t.Fatalf("Resolve(%q, %q): %v", preset.ID, phase.ID, err)
			}
			if phase.Label != plan.PhaseLabel() || phase.Instructions != plan.Instructions() {
				t.Fatalf("catalog mismatch for %s/%s", preset.ID, phase.ID)
			}
		}
	}
}

func TestInstructionsContextRoundTrip(t *testing.T) {
	if got := InstructionsFrom(context.Background()); got != "" {
		t.Fatalf("expected empty instructions from bare context, got %q", got)
	}
	ctx := WithInstructions(context.Background(), "custom rules")
	if got := InstructionsFrom(ctx); got != "custom rules" {
		t.Fatalf("got %q, want %q", got, "custom rules")
	}
}
