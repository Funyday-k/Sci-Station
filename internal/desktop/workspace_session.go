package desktop

import (
	"sync"
)

// A new selection invalidates older pending loads. The live service and origin
// are changed together only after the target has opened and can be restored.
type rootSession struct {
	mu         sync.Mutex
	generation uint64
	active     *workspaceInstance
	closed     bool
	moving     bool
	draining   sync.WaitGroup
}

func (s *rootSession) beginFor(expected *apiServer) uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.moving || expected != nil && (s.active == nil || s.active.api != expected) {
		return 0
	}
	s.generation++
	return s.generation
}
func (s *rootSession) switchTo(token uint64, open func() (*workspaceInstance, error), publish func(*workspaceInstance) error) error {
	// Track pending opens as well as draining instances when the app quits.
	s.mu.Lock()
	if s.closed || token != s.generation {
		s.mu.Unlock()
		return nil
	}
	s.draining.Add(1)
	s.mu.Unlock()
	defer s.draining.Done()
	candidate, err := open()
	if err != nil {
		return err
	}
	s.mu.Lock()
	if s.closed || token != s.generation {
		s.mu.Unlock()
		candidate.close()
		return nil
	}
	previous := s.active
	if err = publish(candidate); err != nil {
		s.mu.Unlock()
		candidate.close()
		return err
	}
	s.active = candidate
	if previous != nil {
		if previous.cancelRequests != nil {
			previous.cancelRequests()
		}
		s.draining.Add(1)
		go func() { defer s.draining.Done(); previous.close() }()
	}
	s.mu.Unlock()
	return nil
}
func (s *rootSession) shutdown() {
	s.mu.Lock()
	s.closed = true
	old := s.active
	s.active = nil
	if old != nil && old.cancelRequests != nil {
		old.cancelRequests()
	}
	s.mu.Unlock()
	if old != nil {
		old.close()
	}
	s.draining.Wait()
}
