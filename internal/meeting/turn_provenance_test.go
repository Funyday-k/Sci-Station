package meeting

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"scistation.local/desktop/internal/workspace"
)

func TestModelHandoffRetainsPublicRecordAcrossReturnAndIsolatesPrivateMemory(t *testing.T) {
	e, project := engine(t, func(context.Context, string, string, string, string) (string, error) {
		t.Fatal("building a prompt must not call the gateway")
		return "", nil
	})
	const seat = "member-1"
	s := &Session{
		Project: project,
		Members: []Member{{ID: seat, Model: "vendor/a", PreviousModel: "vendor/b", SwitchedAfterRound: 2, ModelEpoch: 2}},
		Seats:   []string{seat},
		Rounds: []Round{
			{Number: 1, Preset: "work", Phase: "work", Settings: Settings{Models: map[string]string{seat: "vendor/a"}}, Turns: []Turn{{
				Seat: seat, Model: "vendor/a", Status: "done", Text: "FIRST_PUBLIC", Points: []DiscussionPoint{{ID: "r1-s1-p1", Text: "FIRST_PUBLIC"}},
				Children: []Child{{Status: "done", Text: "FIRST_PRIVATE"}}, Changes: []workspace.Change{{Path: "previously-saved.txt"}},
			}}},
			{Number: 2, Preset: "work", Phase: "work", Turns: []Turn{{
				Seat: seat, Model: "vendor/b", Status: "done", Text: "SECOND_PUBLIC",
				Positions: []Position{{PointID: "r1-s1-p1", Stance: "oppose", Reason: "SECOND_PUBLIC"}},
				Children:  []Child{{Status: "done", Text: "SECOND_PRIVATE"}},
			}}},
			{Number: 3, Preset: "work", Phase: "work", Turns: []Turn{{Seat: seat, Model: "vendor/a", Status: "done", Text: "CURRENT_PUBLIC", Children: []Child{{Status: "done", Text: "CURRENT_PRIVATE"}}}}},
			{Number: 4, Preset: "work", Phase: "work", Turns: []Turn{{Seat: seat, Model: "vendor/a", Status: "running"}}},
		},
	}
	data, err := e.context(s, 0, "")
	if err != nil {
		t.Fatal(err)
	}
	statements := data["prior_statements"].([]publicStatement)
	if len(statements) != 3 || statements[0].Model != "vendor/a" || statements[1].Model != "vendor/b" || statements[1].Positions[0].PointID != "r1-s1-p1" {
		t.Fatalf("public models or point links changed: %+v", statements)
	}
	if !strings.Contains(marshal(data["peer_changes"]), "previously-saved.txt") {
		t.Fatal("the new model did not receive visible earlier work from the same seat")
	}
	if got := marshal(data["model_handoff"]); !strings.Contains(got, `"after_round":2`) || !strings.Contains(got, `"previous_model":"vendor/b"`) {
		t.Fatalf("handoff missing: %s", got)
	}
	prompt := marshal(data)
	if !strings.Contains(prompt, "CURRENT_PRIVATE") || strings.Contains(prompt, "FIRST_PRIVATE") || strings.Contains(prompt, "SECOND_PRIVATE") {
		t.Fatal("private child memory crossed a model handoff or omitted the current model's own memory")
	}
	point := continuousPoints(statements, 2).Points[0]
	if point.Model != "vendor/a" || point.Positions[seat].Model != "vendor/b" {
		t.Fatalf("compacted source lost its model: %+v", point)
	}
}

func TestModelSwitchPreservesHistoricalCitationReportAndTranscript(t *testing.T) {
	e, project := engine(t, func(context.Context, string, string, string, string) (string, error) {
		t.Fatal("inspecting frozen history must not call a model")
		return "", nil
	})
	s, err := e.CreateConfigured("Historical provenance", project, []Member{{Model: "vendor/a", Label: "First version"}}, "work")
	if err != nil {
		t.Fatal(err)
	}
	seat := s.Seats[0]
	s.Rounds = []Round{
		{Number: 1, Preset: "work", Phase: "work", Turns: []Turn{{
			Seat: seat, Model: "vendor/a", ModelLabel: "First version", Status: "done", Text: "The initial model supports the proposal.",
			Points:    []DiscussionPoint{{ID: "r1-s1-p1", Text: "The initial model supports the proposal."}},
			Positions: []Position{{PointID: "r1-s1-p1", Stance: "support", Reason: "The initial model supports the proposal."}},
		}}},
		{Number: 2, Preset: "work", Phase: "work", Settings: Settings{Models: map[string]string{seat: "vendor/b"}}, Turns: []Turn{{
			Seat: seat, Model: "vendor/b", ModelLabel: "Second version", Status: "done", Text: "The replacement model has reservations.",
			Positions: []Position{{PointID: "r1-s1-p1", Stance: "qualified", Reason: "The replacement model has reservations."}},
		}}},
	}
	s.Members[0].Model, s.Members[0].Label = "vendor/b", "Second version"
	s.Members[0].PreviousModel, s.Members[0].ModelEpoch, s.Members[0].SwitchedAfterRound = "vendor/a", 1, 1
	if err = e.save(s); err != nil {
		t.Fatal(err)
	}
	s, err = e.Get(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	material := reportMaterials(s)
	projection, err := material.forReportPrompt()
	if err != nil {
		t.Fatal(err)
	}
	if len(projection.Sources) != 2 {
		t.Fatalf("unexpected report sources: %+v", projection.Sources)
	}
	old, current := projection.Sources[0], projection.Sources[1]
	if old.Model != "vendor/a" || old.SeatID != seat || old.Seat != "First version · 席位 1" ||
		current.Model != "vendor/b" || current.SeatID != seat || current.Seat != "Second version" {
		t.Fatalf("report projection confused current and historical speakers: old %+v, current %+v", old, current)
	}
	body := reportBody{Outcome: []reportParagraph{{
		Text:     "The first contribution supports the proposal [R1 · " + seat + "/vendor/a].",
		Evidence: []reportEvidence{{ID: old.ID, Quote: old.Text}},
	}}}
	markdown, err := body.render(projection)
	if err != nil || !strings.Contains(markdown, "第 1 轮 · First version · 席位 1（vendor/a）") {
		t.Fatalf("historical citation failed: %s, %v", markdown, err)
	}
	body.Outcome[0].Text = strings.ReplaceAll(body.Outcome[0].Text, "vendor/a", "vendor/b")
	if _, err = body.render(projection); err == nil {
		t.Fatal("accepted a citation of the old wording under the replacement model")
	}
	appendix := material.appendices()
	if !strings.Contains(appendix, "Second version（vendor/b） · 有保留") || !strings.Contains(appendix, "此前由 First version · 席位 1（vendor/a） 表态为认同") {
		t.Fatalf("position history lost the two speakers: %s", appendix)
	}
	transcript, err := e.Markdown(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"模型 vendor/a", "模型 vendor/b", old.Text, current.Text} {
		if !strings.Contains(transcript, want) {
			t.Errorf("transcript omitted %q", want)
		}
	}
}

func TestEffortChangePreservesSameModelMemory(t *testing.T) {
	e, project := engine(t, func(context.Context, string, string, string, string) (string, error) {
		t.Fatal("building a prompt must not call the gateway")
		return "", nil
	})
	s := &Session{
		Project: project,
		Seats:   []string{"member-1"},
		Members: []Member{{ID: "member-1", Model: "codex/main", Effort: "high", Version: 1}},
		Rounds: []Round{
			{Number: 1, Preset: "work", Phase: "work", Turns: []Turn{{
				Seat: "member-1", Model: "codex/main", Status: "done", Text: "Earlier turn from the same model.", Children: []Child{{Status: "done", Text: "SAME_PROVIDER_HISTORY"}},
			}}},
			{Number: 2, Preset: "work", Phase: "work", Turns: []Turn{{Seat: "member-1", Model: "codex/main", Status: "running"}}},
		},
	}
	data, err := e.context(s, 0, "")
	if err != nil {
		t.Fatal(err)
	}
	if data["model_handoff"] != nil || !strings.Contains(marshal(data["own_private_child_memory"]), "SAME_PROVIDER_HISTORY") {
		t.Fatal("changing effort invalidated same-model private memory")
	}
	members := data["members"].([]Member)
	if len(members) != 1 || members[0].Model != "codex/main" || members[0].Effort != "high" {
		t.Fatalf("effort change missing from the current roster: %+v", members)
	}
}

func TestReplacementModelAuthorsReportWithoutReassigningOldEvidence(t *testing.T) {
	e, project := engine(t, func(ctx context.Context, seat, model, prompt, _ string) (string, error) {
		var input struct {
			Stage   string
			Meeting reportMaterial
		}
		if err := json.Unmarshal([]byte(prompt), &input); err != nil {
			return "", err
		}
		if seat != "member-1" || model != "vendor/replacement" || len(input.Meeting.Sources) != 1 || input.Meeting.Sources[0].Model != "codex/original" {
			return "", fmt.Errorf("report changed author or historical evidence: seat=%q, model=%q, sources=%+v", seat, model, input.Meeting.Sources)
		}
		switch input.Stage {
		case "drafting":
			return draftReply, nil
		case "reviewing":
			return reviewedReply, nil
		case "revising":
			return finalReply, nil
		}
		return "", fmt.Errorf("unexpected report stage %q", input.Stage)
	})
	s, err := createTestMeeting(e, "Consider the pilot", project, "codex/original")
	if err != nil {
		t.Fatal(err)
	}
	s.Rounds = []Round{{Number: 1, Turns: []Turn{{Seat: "member-1", Status: "done", Model: "codex/original", Text: "I propose a limited pilot."}}}}
	if err = e.save(s); err != nil {
		t.Fatal(err)
	}
	s, err = changeSeatForTest(e, s.ID, "member-1", "vendor/replacement", "auto", 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.ChangeReport(s.ID, reportAction(s, "finish")); err != nil {
		t.Fatal(err)
	}
	s = reportSettled(t, e, s.ID)
	if s.Report.Status != "ready" || s.Report.AuthorModel != "vendor/replacement" || !strings.Contains(s.Report.Markdown, "codex/original") {
		t.Fatalf("replacement author or historical provenance lost: %+v", s.Report)
	}
}

func TestReportAgendaPreservesRecordedAuthorsAfterSeatChanges(t *testing.T) {
	reviseID := ""
	e, project := engine(t, func(_ context.Context, _, _, prompt, _ string) (string, error) {
		if strings.HasPrefix(prompt, "AGENDA DRAFT REQUEST") {
			return `{"agenda":[{"title":"Original chair topic","kind":"discussion"},{"title":"Chair topic for host edit","kind":"discussion"},{"title":"Chair topic for model edit","kind":"discussion"}]}`, nil
		}
		return fmt.Sprintf(`{"action":"say","text":"The public evidence narrows the scope.","agenda_updates":[{"op":"revise","item_id":%q,"title":"Revised from public evidence","reason":"The public evidence narrows the scope."},{"op":"add","title":"New discussion topic","reason":"The remaining evidence needs a separate check."}]}`, reviseID), nil
	})
	s, err := e.CreateConfigured("Assess evidence", project, []Member{{Model: "chair/original", Label: "Original Chair"}}, "review", AgendaInput{Title: "Host topic"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.StartAgendaDraft(s.ID, &s.AgendaVersion); err != nil {
		t.Fatal(err)
	}
	s = waitForAgenda(t, e, s.ID)
	if len(s.Agenda) != 4 || len(s.Rounds) != 0 {
		t.Fatalf("expected three chair topics before any public turns: %+v", s.Agenda)
	}
	seat := s.Seats[0]
	reviseID = s.Agenda[3].ID
	s, err = changeSeatForTest(e, s.ID, seat, "chair/revising", "auto", 0)
	if err != nil {
		t.Fatal(err)
	}
	s, err = hostEdit(t, e, s.ID, fmt.Sprintf(`{"op":"edit_agenda","item_id":%q,"title":"Renamed by host","expected_version":0}`, s.Agenda[2].ID))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.Start(s.ID, "", "", 0); err != nil {
		t.Fatal(err)
	}
	s = settled(t, e, s.ID)
	s, err = changeSeatForTest(e, s.ID, seat, "chair/current", "auto", 1)
	if err != nil {
		t.Fatal(err)
	}

	projection, err := reportMaterials(s).forReportPrompt()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]reportSource{}
	for _, source := range projection.Sources {
		if source.Kind == "agenda" {
			got[source.Text] = source
		}
	}
	for _, want := range []struct {
		title, seat, label, model string
		round                     int
	}{
		{"Host topic", "user", "主持人", "", 0},
		{"Original chair topic", seat, "Original Chair · 席位 1", "chair/original", 0},
		{"Renamed by host", "user", "主持人", "", 0},
		{"Revised from public evidence", seat, "Name chair/revising · 席位 1", "chair/revising", 1},
		{"New discussion topic", seat, "Name chair/revising · 席位 1", "chair/revising", 1},
	} {
		source := got[want.title]
		if source.SeatID != want.seat || source.Seat != want.label || source.Model != want.model || source.Round != want.round {
			t.Errorf("report attribution for %q: %+v", want.title, source)
		}
	}
	body := reportBody{Outcome: []reportParagraph{{
		Text: "The first chair proposed a topic, and the host revised another.",
		Evidence: []reportEvidence{
			{ID: got["Original chair topic"].ID, Quote: "Original chair topic"},
			{ID: got["Renamed by host"].ID, Quote: "Renamed by host"},
			{ID: "R1-T1", Quote: "The public evidence narrows the scope."},
		},
	}}}
	markdown, err := body.render(projection)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"议程 · Original Chair · 席位 1（chair/original） · Original chair topic", "议程 · 主持人 · Renamed by host"} {
		if !strings.Contains(markdown, want) {
			t.Errorf("report citation omitted %q: %s", want, markdown)
		}
	}
}
