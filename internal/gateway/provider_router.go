// Routing and Retry-After handling adapted from yetone/magpie at
// 4716a77ff9f8e6bd7ff64780f81674de0fee805e, internal/routes/routes.go
// and internal/gateway/{fallback,routing}.go. See LICENSE.
package gateway

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// EmbeddedProfiles verifies the current workspace binding whenever a slot is
// resolved, including anonymous loopback profiles (slot == "").
type EmbeddedProfiles interface {
	ProviderConfig() ProviderConfig
	ResolveSlot(profile ProviderProfile, slot string) (string, error)
}

// AttemptRecord contains only public identifiers and sanitized usage evidence.
// Each outbound call, including a failed image attempt, owns a distinct ID.
type AttemptRecord struct {
	AttemptID          string         `json:"attempt_id"`
	InvocationID       string         `json:"invocation_id"`
	ProfileID          string         `json:"profile_id"`
	Provider           string         `json:"provider,omitempty"`
	RequestedModel     string         `json:"requested_model"`
	ServedModel        string         `json:"served_model,omitempty"`
	Protocol           string         `json:"protocol"`
	Status             string         `json:"status"`
	Usage              map[string]any `json:"usage,omitempty"`
	AlternateEndpoint  bool           `json:"alternate_endpoint,omitempty"`
	NonStandardPricing bool           `json:"nonstandard_pricing,omitempty"`
	UsagePreliminary   bool           `json:"usage_preliminary,omitempty"`
	ChargePreliminary  bool           `json:"charge_preliminary,omitempty"`
}

type InvocationResult struct {
	Status       string          `json:"status"`
	InvocationID string          `json:"invocation_id"`
	Text         string          `json:"text,omitempty"`
	Attempts     []AttemptRecord `json:"attempts"`
}

// CooldownError gives the earliest time a selected, rate-limited slot/model
// becomes eligible. The router never sleeps or replays an attempt on a timer.
type CooldownError struct {
	RetryAt time.Time
}

func (e *CooldownError) Error() string {
	return fmt.Sprintf("所选模型暂时受服务限流，可于 %s 重试", e.RetryAt.Format(time.RFC3339Nano))
}

type providerBinding struct{ profileID, baseURL string }
type slotBinding struct {
	providerBinding
	slot string
}
type modelSlot struct {
	slotBinding
	model string
}
type rateRest struct {
	until   time.Time
	backoff time.Duration
}
type routerState struct {
	mu       sync.Mutex
	next     map[providerBinding]int
	rests    map[modelSlot]rateRest
	rejected map[slotBinding]map[[sha256.Size]byte]struct{}
	now      func() time.Time
}

func (s *routerState) clock() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

type routeMember struct {
	profile ProviderProfile
	model   ProviderModel
}

func (m routeMember) textOnly() bool {
	inputs := m.model.InputModalities
	return len(inputs) != 0 && !slices.Contains(inputs, "image") && !slices.Contains(inputs, "vision")
}

type routeSelection struct {
	id, effort string
	hasImages  bool
}

// Only explicitly selected candidates can enter the plan. If any enabled
// member supports (or may support) images, an unrelated failure on that member
// cannot silently downgrade a routed request to a text-only member.
func (s routeSelection) members(config ProviderConfig) []routeMember {
	ids := []string{s.id}
	for _, route := range config.Routes {
		if route.ID == s.id {
			ids = route.Members
			break
		}
	}
	available := make(map[string]routeMember)
	for _, profile := range config.Profiles {
		if !profile.Enabled {
			continue
		}
		for _, model := range profile.Models {
			// Every request contains a user text message, including visual calls.
			if len(model.InputModalities) != 0 && !slices.Contains(model.InputModalities, "text") {
				continue
			}
			if s.effort == "auto" || slices.Contains(model.Efforts, s.effort) {
				available[model.ID] = routeMember{profile, model}
			}
		}
	}
	var members []routeMember
	visual := false
	for _, id := range ids {
		if member, ok := available[id]; ok {
			members = append(members, member)
			visual = visual || !member.textOnly()
		}
	}
	if s.hasImages && visual {
		members = slices.DeleteFunc(members, routeMember.textOnly)
	}
	return members
}

// allows revalidates only the originally selected destination. Current route
// members may revoke a dispatch, but cannot add a destination to this call.
func (s routeSelection) allows(config ProviderConfig, planned routeMember, slot string) bool {
	for _, live := range s.members(config) {
		if live.profile.ID == planned.profile.ID && live.profile.BaseURL == planned.profile.BaseURL &&
			live.profile.Kind == planned.profile.Kind && live.model.ID == planned.model.ID &&
			live.model.Model == planned.model.Model && live.model.PreferredProtocol == planned.model.PreferredProtocol &&
			(!s.hasImages || planned.textOnly() || !live.textOnly()) {
			return (slot == "" && len(live.profile.KeySlots) == 0) || slices.Contains(live.profile.KeySlots, slot)
		}
	}
	return false
}

// claimSlot advances one shared cursor under lock. Each invocation can visit
// a slot only once per model, even if other calls change the cursor mid-route.
func (s *routerState) claimSlot(m routeMember, visited map[string]bool) (modelSlot, bool, time.Time) {
	binding := providerBinding{m.profile.ID, m.profile.BaseURL}
	slots := m.profile.KeySlots
	if len(slots) == 0 {
		slots = []string{""}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.clock()
	var earliest time.Time
	for offset := range slots {
		idx := (s.next[binding] + offset) % len(slots)
		key := modelSlot{slotBinding{binding, slots[idx]}, m.model.Model}
		if until := s.rests[key].until; until.After(now) {
			earliest = earliestTime(earliest, until)
			continue
		}
		if visited[key.slot] {
			continue
		}
		if s.next == nil {
			s.next = make(map[providerBinding]int)
		}
		s.next[binding] = (idx + 1) % len(slots)
		visited[key.slot] = true
		return key, true, time.Time{}
	}
	return modelSlot{}, false, earliest
}

func earliestTime(a, b time.Time) time.Time {
	if a.IsZero() || (!b.IsZero() && b.Before(a)) {
		return b
	}
	return a
}

func retryAt(header string, now time.Time) (time.Time, bool) {
	value := strings.TrimSpace(header)
	if t, err := http.ParseTime(value); err == nil {
		return t, true
	}
	if seconds, err := strconv.ParseUint(value, 10, 32); err == nil {
		return now.Add(time.Duration(seconds) * time.Second), true
	}
	return time.Time{}, false
}

func (s *routerState) rateLimited(slot modelSlot, header string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rests == nil {
		s.rests = make(map[modelSlot]rateRest)
	}
	rest := s.rests[slot]
	now := s.clock()
	until, supplied := retryAt(header, now)
	if !supplied || !until.After(now) {
		rest.backoff = min(time.Minute, max(time.Second, 2*rest.backoff))
		until = now.Add(rest.backoff)
	}
	if until.After(rest.until) {
		rest.until = until
	}
	s.rests[slot] = rest
}

func (s *routerState) succeeded(slot modelSlot) {
	s.mu.Lock()
	defer s.mu.Unlock()
	// A different in-flight request may already have rested this slot.
	if !s.rests[slot].until.After(s.clock()) {
		delete(s.rests, slot)
	}
}

func (s *routerState) availability(slot modelSlot, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, rejected := s.rejected[slot.slotBinding][sha256.Sum256([]byte(key))]; rejected {
		return errRejectedSlot
	}
	// Recheck after vault I/O and on excerpt retries. Another in-flight
	// request may have rested the same slot since claimSlot selected it.
	if until := s.rests[slot].until; until.After(s.clock()) {
		return &CooldownError{RetryAt: until}
	}
	return nil
}

func (s *routerState) reject(slot slotBinding, key string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rejected == nil {
		s.rejected = make(map[slotBinding]map[[sha256.Size]byte]struct{})
	}
	if s.rejected[slot] == nil {
		s.rejected[slot] = make(map[[sha256.Size]byte]struct{})
	}
	s.rejected[slot][sha256.Sum256([]byte(key))] = struct{}{}
}

type attemptOutcome struct {
	status    string
	retryable bool
}

func classifyAttempt(err error, committed bool) attemptOutcome {
	var httpErr *providerHTTPError
	switch {
	case err == nil:
		return attemptOutcome{status: "completed"}
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return attemptOutcome{status: "cancelled"}
	case errors.Is(err, errProviderRefused):
		return attemptOutcome{status: "refused"}
	case committed, errors.Is(err, errProviderIncomplete):
		return attemptOutcome{status: "incomplete"}
	case errors.Is(err, errImageInputUnsupported):
		return attemptOutcome{status: "unsupported_image"}
	case errors.As(err, &httpErr):
		if httpErr.KeyRejected {
			return attemptOutcome{status: "rejected"}
		}
		switch httpErr.Status {
		case 401:
			return attemptOutcome{status: "rejected"}
		case 403:
			return attemptOutcome{status: "forbidden"}
		case 429:
			return attemptOutcome{status: "rate_limited", retryable: true}
		case 408, 500, 502, 503, 504, 529:
			return attemptOutcome{status: "failed", retryable: true}
		}
	}
	return attemptOutcome{status: "failed"}
}

// dispatch tracks commitment independently of whether the caller registered
// an observer, or a key/image echo guard withheld a partial delta.
func (g *Gateway) dispatch(ctx context.Context, result *InvocationResult, m routeMember, key, effort string, msgs []message, images []wireImage, cb streamCallbacks) (attemptOutcome, error) {
	attemptID := ""
	committed := false
	cb.dispatched = func() { attemptID = rand.Text() }
	cb.committed = func() { committed = true }
	answer, err := g.providerAttempt(ctx, m.profile, m.model, key, effort, msgs, images, true, cb)
	if ctx.Err() != nil {
		err = ctx.Err()
	}
	outcome := classifyAttempt(err, committed)
	if attemptID != "" {
		safeField := func(value string) string {
			if key != "" && strings.Contains(value, key) {
				return ""
			}
			return value
		}
		result.Attempts = append(result.Attempts, AttemptRecord{
			AttemptID: attemptID, InvocationID: result.InvocationID,
			ProfileID: safeField(m.profile.ID), Provider: safeField(m.profile.Kind), RequestedModel: safeField(m.model.Model), ServedModel: answer.Model,
			Protocol: safeField(m.model.PreferredProtocol), Status: outcome.status, Usage: answer.Usage,
			AlternateEndpoint: !isPresetProviderOrigin(m.profile), NonStandardPricing: answer.NonStandardPricing,
			UsagePreliminary: answer.UsagePreliminary, ChargePreliminary: answer.ChargePreliminary,
		})
	} else {
		outcome.retryable = false
	}
	if err == nil {
		result.Text = answer.Text
	}
	return outcome, err
}

// A profile can use native protocol shapes with an independent billing origin.
func isPresetProviderOrigin(profile ProviderProfile) bool {
	selected, selectedErr := url.Parse(profile.BaseURL)
	preset, presetErr := url.Parse(providerPresets[profile.Kind].baseURL)
	return selectedErr == nil && presetErr == nil && selected.Scheme == "https" &&
		preset.Scheme == selected.Scheme && preset.Hostname() == selected.Hostname() &&
		(selected.Port() == "" || selected.Port() == "443")
}

var errRejectedSlot = errors.New("所选模型的凭据已被拒绝，请更新相应凭据")
var errMissingSlot = errors.New("请先为所选模型配置凭据")
var errRouteChanged = errors.New("所选路由、凭据槽或模型能力已更改，请重新选择模型")

// resolveAttempt also runs for an excerpt retry: a settings edit between the
// two HTTP calls must still revoke the original destination and key binding.
func (g *Gateway) resolveAttempt(ctx context.Context, selection routeSelection, m routeMember, slot modelSlot) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if !selection.allows(g.embedded.ProviderConfig(), m, slot.slot) {
		return "", errRouteChanged
	}
	key, err := g.embedded.ResolveSlot(m.profile, slot.slot)
	if err != nil {
		return "", errors.New("无法验证所选模型与系统凭据库的绑定")
	}
	if key == "" && !allowsAnonymousProvider(m.profile, m.model, slot.slot) {
		return "", errMissingSlot
	}
	// A user may edit the route while the OS credential lookup is pending.
	if !selection.allows(g.embedded.ProviderConfig(), m, slot.slot) {
		return "", errRouteChanged
	}
	if err := g.router.availability(slot, key); err != nil {
		return "", err
	}
	return key, ctx.Err()
}

// attemptSlot makes at most two calls. Only an explicit image refusal before
// output permits a second call without previews, to this same model and slot.
func (g *Gateway) attemptSlot(ctx context.Context, result *InvocationResult, selection routeSelection, m routeMember, slot modelSlot, msgs, excerpts []message, wire []wireImage, cb streamCallbacks) (attemptOutcome, error) {
	if m.textOnly() {
		msgs, wire = excerpts, nil
	}
	for {
		key, err := g.resolveAttempt(ctx, selection, m, slot)
		if err != nil {
			var rest *CooldownError
			if errors.As(err, &rest) {
				return attemptOutcome{status: "rate_limited", retryable: true}, err
			}
			return attemptOutcome{status: "unavailable", retryable: errors.Is(err, errRejectedSlot) || errors.Is(err, errMissingSlot)}, err
		}
		outcome, err := g.dispatch(ctx, result, m, key, selection.effort, msgs, wire, cb)
		if err == nil {
			g.router.succeeded(slot)
		}
		var httpErr *providerHTTPError
		if errors.As(err, &httpErr) {
			switch {
			case httpErr.KeyRejected || httpErr.Status == 401:
				g.router.reject(slot.slotBinding, key)
			case httpErr.Status == 429:
				g.router.rateLimited(slot, httpErr.RetryAfter)
			}
		}
		if outcome.status != "unsupported_image" || len(wire) == 0 {
			return outcome, err
		}
		msgs, wire = excerpts, nil
	}
}

func (g *Gateway) invokeEmbedded(ctx context.Context, config ProviderConfig, id, effort string, msgs []message, images []InputImage, cb streamCallbacks) (InvocationResult, error) {
	result := InvocationResult{InvocationID: rand.Text(), Attempts: []AttemptRecord{}}
	if err := ctx.Err(); err != nil {
		return result, err
	}
	if effort == "" {
		effort = "auto"
	}
	selection := routeSelection{id, effort, len(images) != 0}
	members := selection.members(config)
	if len(members) == 0 || len(msgs) == 0 || g.embedded == nil {
		return result, errors.New("没有支持此请求与思考程度的已启用模型")
	}
	wire := makeWireImages(images)
	excerpts := msgs
	if len(images) != 0 {
		excerpts = slices.Clone(msgs)
		excerpts[len(excerpts)-1].Content += imageUnavailable
	}
	var lastErr error
	var earliest time.Time
	allRateLimited := true
	for _, m := range members {
		visited := make(map[string]bool)
		for {
			if err := ctx.Err(); err != nil {
				return result, err
			}
			slot, ok, until := g.router.claimSlot(m, visited)
			earliest = earliestTime(earliest, until)
			if !ok {
				break
			}
			outcome, err := g.attemptSlot(ctx, &result, selection, m, slot, msgs, excerpts, wire, cb)
			if err == nil || !outcome.retryable {
				return result, err
			}
			// Rejected or empty bindings are ineligible. They cannot erase the
			// advertised recovery time for the remaining candidates.
			if outcome.status != "unavailable" {
				allRateLimited = allRateLimited && outcome.status == "rate_limited"
				lastErr = err
			} else if lastErr == nil {
				lastErr = err
			}
		}
	}
	if allRateLimited && !earliest.IsZero() {
		return result, &CooldownError{RetryAt: earliest}
	}
	if lastErr == nil {
		lastErr = errors.New("所选路由目前没有可用的模型或凭据")
	}
	return result, lastErr
}
