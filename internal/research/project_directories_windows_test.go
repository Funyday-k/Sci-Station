package research

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestAlternateWorkspaceSpellingCannotReceiveExternalGrant(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	parent := filepath.Join(base, "WorkspaceParent")
	root := filepath.Join(parent, "ManagedWorkspace")
	service := newResearch(t, filepath.Join(root, "research"))
	project := createResearchProject(t, service, "Windows authorization fixture")

	alternateRoot := filepath.Join(parent, "MANAGEDWORKSPACE")
	for _, alias := range []string{
		filepath.Join(base, "WORKSPACEPARENT"),
		alternateRoot,
		filepath.Join(alternateRoot, "research", "workspaces", project.ID),
	} {
		if _, err := IdentifyDirectory(alias); err != nil {
			t.Fatalf("fixture path must identify an existing directory: %v", err)
		}
		if _, err := service.externalDirectory(alias); !errors.Is(err, os.ErrPermission) {
			t.Errorf("protected workspace path %q received an external grant: %v", alias, err)
		}
	}
}
