package meeting

import (
	"errors"
	"fmt"
	"os"
	"sync"
)

type deferredModelCall struct {
	target usageTarget
	call   ModelCall
}

// These records survive transient storage failures for this engine's lifetime.
// The durable pre-dispatch marker continues to show unknown coverage if the
// process exits before the terminal evidence can be written.
type deferredModelUsage struct {
	mu        sync.Mutex
	bySession map[string][]deferredModelCall
}

func (q *deferredModelUsage) retain(target usageTarget, call ModelCall) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.bySession == nil {
		q.bySession = make(map[string][]deferredModelCall)
	}
	q.bySession[target.sessionID] = append(q.bySession[target.sessionID], deferredModelCall{target, call})
}

func (q *deferredModelUsage) pending(id string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.bySession[id]) > 0
}

func (q *deferredModelUsage) forget(id string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	delete(q.bySession, id)
}

// The store lock and q.mu are held through publication. A retry may only
// settle its own saved marker, even if the session was replaced or reset.
func (q *deferredModelUsage) mergeStoredCalls(s *Session) {
	for _, pending := range q.bySession[s.ID] {
		record, err := pending.target.recordForWrite(s)
		if err != nil || *record == nil || (*record).SchemaVersion != modelUsageVersion {
			continue
		}
		(*record).mergeCall(pending.call, false)
	}
}

func (e *Engine) flushDeferredModelUsage() error {
	q := &e.usageRetries
	q.mu.Lock()
	ids := make([]string, 0, len(q.bySession))
	for id := range q.bySession {
		ids = append(ids, id)
	}
	q.mu.Unlock()
	if len(ids) == 0 {
		return nil
	}
	err := e.locked(func() error {
		var result error
		for _, id := range ids {
			if !q.pending(id) {
				continue
			}
			s, err := e.load(id)
			if errors.Is(err, os.ErrNotExist) || errors.Is(err, ErrConversationResetPending) {
				q.forget(id)
				continue
			}
			if err == nil {
				err = e.save(s)
			}
			result = errors.Join(result, err)
		}
		return result
	})
	if err != nil {
		return fmt.Errorf("%w: %w", errSaveModelUsage, err)
	}
	return nil
}
