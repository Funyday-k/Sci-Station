// Package meeting coordinates persistent roundtables. The workspace is the sole editing channel.
package meeting

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"scistation.local/desktop/internal/credentials"
	"scistation.local/desktop/internal/workspace"
)

var ErrConflict = errors.New("session conflict")

const maxInputCharacters = 12000

func ValidateTopic(topic string) error {
	if credentials.ContainsSecret(topic) {
		return credentials.ErrSecretInPrompt
	}
	if strings.TrimSpace(topic) == "" {
		return errors.New("请输入会议议题")
	}
	if utf8.RuneCountInString(topic) > maxInputCharacters {
		return fmt.Errorf("会议议题最多 %d 个字符", maxInputCharacters)
	}
	return nil
}

type Member struct {
	Version            int    `json:"version,omitempty"`
	ModelEpoch         int    `json:"model_epoch,omitempty"`
	PreviousModel      string `json:"previous_model,omitempty"`
	SwitchedAfterRound int    `json:"switched_after_round,omitempty"`
	ID                 string `json:"id"`
	Model              string `json:"model"`
	Label              string `json:"label"`
	Source             string `json:"source"`
	Effort             string `json:"effort"`
}

type Settings struct {
	PromptOverrides map[PromptSurface]*PromptOverride `json:"-"`
	ToolBudget      *ToolBudget                       `json:"tool_budget,omitempty"`
	ModelEpochs     map[string]int                    `json:"model_epochs,omitempty"`
	CatalogModelIDs map[string]bool                   `json:"catalog_model_ids,omitempty"`
	Efforts         map[string]string                 `json:"efforts,omitempty"`
	Models          map[string]string                 `json:"models"`
	ChildModels     map[string]string                 `json:"child_models"`
	CLIPaths        map[string]string                 `json:"cli_paths"`
	Timeout         int                               `json:"timeout"`
	MaxChildren     int                               `json:"max_children"`
	MaxSteps        int                               `json:"max_steps"`
	AllowEdits      bool                              `json:"allow_edits"` // Historical round metadata; new rounds are read-only.
	CodexTransport  string                            `json:"codex_transport,omitempty"`
	MagpiePort      int                               `json:"magpie_port,omitempty"`
}

type exactCatalogKey struct{}

// CatalogModelID resolves the exact model requested by this seat. Only older
// CLI configurations use a provider-prefixed shorthand.
func CatalogModelID(ctx context.Context, seat, model string) string {
	if exact, _ := ctx.Value(exactCatalogKey{}).(bool); exact {
		return model
	}
	return legacyCatalogID(seat, model)
}

type effortKey struct{}
type sessionKey struct{}

func ModelRequest(ctx context.Context) (effort, session string) {
	effort, _ = ctx.Value(effortKey{}).(string)
	session, _ = ctx.Value(sessionKey{}).(string)
	return
}

type codexRouteKey struct{}
type codexRoute struct {
	mode string
	port int
}

// CodexRoute returns the immutable transport selection captured for the current
// round. An empty mode and zero port preserve the native CLI default.
func CodexRoute(ctx context.Context) (mode string, port int) {
	if route, ok := ctx.Value(codexRouteKey{}).(codexRoute); ok {
		return route.mode, route.port
	}
	return "", 0
}

type Child struct {
	Effort      string `json:"effort,omitempty"`
	ID          string `json:"id"`
	Name        string `json:"name,omitempty"`
	Nickname    string `json:"nickname,omitempty"`
	DisplayName string `json:"display_name,omitempty"`
	Task        string `json:"task"`
	Model       string `json:"model"`
	Status      string `json:"status"`
	Text        string `json:"text"`
	Error       string `json:"error"`
	StartedAt   string `json:"started_at,omitempty"`
	FinishedAt  string `json:"finished_at,omitempty"`
}

type Turn struct {
	ModelLabel            string                    `json:"model_label,omitempty"`
	ModelSource           string                    `json:"model_source,omitempty"`
	ProposedBoardUpdates  []boardUpdate             `json:"proposed_board_updates,omitempty"`
	Points                []DiscussionPoint         `json:"points,omitempty"`
	Positions             []Position                `json:"positions,omitempty"`
	ProposedAgendaUpdates []agendaProposal          `json:"proposed_agenda_updates,omitempty"`
	Effort                string                    `json:"effort,omitempty"`
	Seat                  string                    `json:"seat"`
	Model                 string                    `json:"model"`
	Status                string                    `json:"status"`
	Text                  string                    `json:"text"`
	Error                 string                    `json:"error"`
	Children              []Child                   `json:"children"`
	Changes               []workspace.Change        `json:"changes"`
	Reads                 map[string]workspace.File `json:"reads"`
	StartedAt             string                    `json:"started_at,omitempty"`
	FinishedAt            string                    `json:"finished_at,omitempty"`
}

type ProjectRuleVersion struct {
	Path   string `json:"path"`
	Digest string `json:"digest"`
}

// ProjectRuleSnapshot describes the imported guidance fixed at round start.
// Only the version metadata is persisted. The guidance is held by the runner.
type ProjectRuleSnapshot struct {
	Versions []ProjectRuleVersion
	Guidance string
}

type Round struct {
	PromptOverride    *PromptOverride       `json:"prompt_override,omitempty"`
	LabRun            *LabRunRecord         `json:"lab_run,omitempty"`
	MaterialIDs       []string              `json:"material_ids,omitempty"`
	Checkpoint        *ContinuousCheckpoint `json:"checkpoint,omitempty"`
	Auto              bool                  `json:"auto,omitempty"`
	ProjectRules      *[]ProjectRuleVersion `json:"project_rules,omitempty"`
	PluginGuidance    []PluginGuidance      `json:"plugin_guidance,omitempty"`
	AgendaItemID      string                `json:"agenda_item_id,omitempty"`
	ProposedFollowups []AgendaInput         `json:"proposed_followups,omitempty"`
	Number            int                   `json:"number"`
	Preset            string                `json:"preset"`
	Phase             string                `json:"phase"`
	Note              string                `json:"note"`
	Target            string                `json:"target"`
	CreatedAt         string                `json:"created_at"`
	Turns             []Turn                `json:"turns"`
	Settings          Settings              `json:"settings"`
}

type Event struct {
	ID          int    `json:"id"`
	Type        string `json:"type"`
	Seat        string `json:"seat"`
	Detail      string `json:"detail"`
	At          string `json:"at"`
	Round       int    `json:"round,omitempty"`
	ChildID     string `json:"child_id,omitempty"`
	OperationID string `json:"operation_id,omitempty"`
	RawExcerpt  string `json:"raw_excerpt,omitempty"`
	Step        int    `json:"step,omitempty"`
	FileVersion string `json:"file_version,omitempty"`
}

// Operation is a write-ahead record. Unknown outcomes are inspected, never replayed.
type Operation struct {
	ID              string            `json:"id"`
	Seat            string            `json:"seat"`
	Round           int               `json:"round"`
	Path            string            `json:"path"`
	ExpectedVersion string            `json:"expected_version"`
	Text            string            `json:"text"`
	Status          string            `json:"status"`
	Error           string            `json:"error,omitempty"`
	Change          *workspace.Change `json:"change,omitempty"`
}

type UserChange struct {
	At     string           `json:"at"`
	Change workspace.Change `json:"change"`
}

type Session struct {
	AgendaPrompt      *PromptOverride   `json:"agenda_prompt_override,omitempty"`
	LabThread         *LabThread        `json:"lab_thread,omitempty"`
	SeatOverrides     map[string]Member `json:"seat_overrides,omitempty"`
	Board             MeetingBoard      `json:"board"`
	Materials         []Material        `json:"materials"`
	Continuous        *ContinuousState  `json:"continuous,omitempty"`
	Report            *MeetingReport    `json:"report,omitempty"`
	AgendaDraftStatus string            `json:"agenda_draft_status,omitempty"`
	AgendaDraftError  string            `json:"agenda_draft_error,omitempty"`
	Agenda            []AgendaItem      `json:"agenda,omitempty"`
	ActiveAgendaID    string            `json:"active_agenda_id,omitempty"`
	AgendaVersion     int               `json:"agenda_version"`
	Members           []Member          `json:"members,omitempty"`
	Preset            string            `json:"preset"`
	ID                string            `json:"id"`
	Topic             string            `json:"topic"`
	Title             string            `json:"title,omitempty"`
	ProjectID         string            `json:"project_id,omitempty"`
	Project           string            `json:"project"`
	Seats             []string          `json:"seats"`
	Status            string            `json:"status"`
	CreatedAt         string            `json:"created_at"`
	UpdatedAt         string            `json:"updated_at"`
	Rounds            []Round           `json:"rounds"`
	Events            []Event           `json:"events"`
	CancelRequested   bool              `json:"cancel_requested"`
	UserChanges       []UserChange      `json:"user_changes"`
	Operations        []Operation       `json:"operations"`
}

type Summary struct {
	LabThread     *LabThread        `json:"lab_thread,omitempty"`
	SeatOverrides map[string]Member `json:"seat_overrides,omitempty"`
	Members       []Member          `json:"members,omitempty"`
	Preset        string            `json:"preset"`
	ID            string            `json:"id"`
	Topic         string            `json:"topic"`
	Title         string            `json:"title,omitempty"`
	ProjectID     string            `json:"project_id,omitempty"`
	Project       string            `json:"project"`
	Seats         []string          `json:"seats"`
	Status        string            `json:"status"`
	CreatedAt     string            `json:"created_at"`
	UpdatedAt     string            `json:"updated_at"`
	RoundCount    int               `json:"round_count"`

	HasResearchCitations bool `json:"-"`
}

type Engine struct {
	conversationAccess  func(string) error
	anyResetPending     func() bool
	checkGeneration     func(string, uint64) error
	aiEnabled           func(string) (bool, error)
	researchReads       ResearchReads
	managedRoot         string
	previousRoots       []string
	readReviews         readReviewQueue
	presence            boardPresenceHub
	projectRuleSnapshot func(ProjectScope) (ProjectRuleSnapshot, error)
	projectAccess       func(string, func(*os.Root) error) error
	pluginGuidance      func() ([]PluginGuidance, error)
	dir                 string
	call                func(context.Context, string, string, string, string) (string, error)
	settings            func() Settings
	mu                  sync.Mutex
	cancelMu            sync.Mutex
	cancels             map[string]context.CancelFunc
	activeRounds        map[string]int
	workers             sync.WaitGroup
	shuttingDown        bool
	backgroundErr       error
	agendaDraftCancels  map[string]context.CancelFunc
	reportCancels       map[string]context.CancelFunc
	titleFlights        map[string]*titleFlight // guarded by cancelMu, shared with Shutdown registration
}

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }
func newID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func New(dir string, call func(context.Context, string, string, string, string) (string, error), settings func() Settings) (*Engine, error) {
	return NewWithProjectAccess(dir, call, settings, nil)
}

// NewWithProjectAccess installs workspace authority before examining saved sessions.
func NewWithProjectAccess(dir string, call func(context.Context, string, string, string, string) (string, error), settings func() Settings, access func(string, func(*os.Root) error) error) (*Engine, error) {
	if call == nil || settings == nil {
		return nil, errors.New("model call and settings getter are required")
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if err = workspace.ManagedMkdirAll(abs, 0700); err != nil {
		return nil, err
	}
	e := &Engine{dir: abs, projectAccess: access, call: call, settings: settings, cancels: make(map[string]context.CancelFunc), activeRounds: make(map[string]int)}
	if err := e.visitSessions(nil); err != nil {
		return nil, err
	}
	return e, nil
}
