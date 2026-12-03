// Remember only a selection. The mode verifies it against the current session list.
function selectionKey(workspace, projectId, generation, mode) {
  return "sci.ai.selection." + JSON.stringify([workspace, projectId || "", generation || 0, mode]);
}

export function lastSession(workspace, projectId, generation, mode) {
  if (!workspace) return "";
  try {
    return sessionStorage.getItem(selectionKey(workspace, projectId, generation, mode)) || "";
  } catch {
    return "";
  }
}

export function rememberSession(workspace, projectId, generation, mode, id) {
  if (!workspace) return;
  const key = selectionKey(workspace, projectId, generation, mode);
  try {
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
  } catch {
    // Storage can be unavailable in a private or quota-limited WebView.
  }
}
