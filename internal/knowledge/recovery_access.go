package knowledge

// Recovery must remain accessible when an unrelated primary or a history
// pointer is damaged. Claims can be authorized directly from each staged copy.
// A relation resolves its endpoint claims without trusting a damaged review pointer.
func (r *Repository) recoveryScope(f files, a Access) func([]byte, bool) error {
	return func(raw []byte, atom bool) error {
		rec, err := Parse(raw, atom)
		if err != nil {
			return ErrHidden
		}
		if atom {
			return authorizeAtom(a, rec)
		}
		c, err := collectPrimaries(f, true)
		if err != nil {
			return err
		}
		return c.authorize(a, rec)
	}
}

func (r *Repository) Recoveries(a Access) ([]Recovery, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	f, err := r.scoped(a)
	if err != nil {
		return nil, err
	}
	items, err := f.recoveries(a.Project, r.recoveryScope(f, a))
	if err != nil {
		return nil, err
	}
	if err = a.Check(); err != nil {
		return nil, err
	}
	return items, nil
}

func (r *Repository) Reconcile(a Access, op, previewToken string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	f, err := r.scoped(a)
	if err != nil {
		return err
	}
	return f.reconcile(op, a.Project, previewToken, r.recoveryScope(f, a))
}

func (r *Repository) Cleanup(a Access, op, previewToken string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	f, err := r.scoped(a)
	if err != nil {
		return err
	}
	return f.cleanup(op, a.Project, previewToken, r.recoveryScope(f, a))
}
