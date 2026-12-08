const ACTIONS = Object.freeze([
  ["copy_path", "复制路径", "Copy path"],
  ["open_terminal", "在 Terminal 中打开", "Open in Terminal"],
  ["update", "更新版本", "Update version"],
]);

/** @param {{list: HTMLElement, requestJSON: Function, text: Function, onRefresh: Function, onStatus: Function}} options */
export function bindCLIContextMenu({list, requestJSON, text, onRefresh, onStatus}) {
  if (!list) return () => {};
  let menu = null;
  let activeRow = null;

  const close = (restoreFocus = false) => {
    if (!menu) return;
    menu.remove();
    menu = null;
    activeRow.setAttribute("aria-expanded", "false");
    activeRow.removeAttribute("aria-controls");
    if (restoreFocus) activeRow.focus();
    activeRow = null;
  };

  const copyWithSelection = (value) => {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    try {
      area.select();
      return document.execCommand("copy");
    } finally {
      area.remove();
    }
  };

  const copyText = value => navigator.clipboard
    ? navigator.clipboard.writeText(value).then(() => true, () => copyWithSelection(value))
    : copyWithSelection(value);

  const open = (row, x, y) => {
    close();
    activeRow = row;
    row.setAttribute("aria-expanded", "true");
    menu = document.createElement("div");
    menu.id = "cli-context-menu";
    menu.className = "menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", text("CLI 操作", "CLI actions"));
    menu.style.position = "fixed";
    menu.style.zIndex = "var(--z-modal)";
    row.setAttribute("aria-controls", menu.id);
    for (const [action, zh, en] of ACTIONS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "menu-item";
      button.setAttribute("role", "menuitem");
      button.dataset.cliAction = action;
      button.textContent = text(zh, en);
      menu.append(button);
    }
    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    menu.style.left = `${Math.max(8, Math.min(x, viewportWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, viewportHeight - rect.height - 8))}px`;
    menu.querySelector("[role=menuitem]").focus();
  };

  const onContextMenu = (event) => {
    const row = event.target.closest(".client-row[data-cli-id]");
    if (!row || !list.contains(row)) return;
    event.preventDefault();
    open(row, event.clientX, event.clientY);
  };
  const onKeyDown = (event) => {
    const row = event.target.closest(".client-row[data-cli-id]");
    if (!row || !list.contains(row)) return;
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      open(row, rect.left, rect.bottom);
    }
  };
  const onMenuKey = (event) => {
    if (!menu) return;
    const items = [...menu.querySelectorAll("[role=menuitem]")];
    const index = items.indexOf(document.activeElement);
    let next = null;
    if (event.key === "Escape") { event.preventDefault(); close(true); return; }
    if (event.key === "ArrowDown") next = items[(index + 1) % items.length];
    if (event.key === "ArrowUp") next = items[(index - 1 + items.length) % items.length];
    if (event.key === "Home") next = items[0];
    if (event.key === "End") next = items.at(-1);
    if (next) { event.preventDefault(); next.focus(); }
  };
  const onClick = async (event) => {
    if (!menu) return;
    const button = event.target.closest("[data-cli-action]");
    if (!button || !menu.contains(button)) return;
    const client = {id: activeRow.dataset.cliId, path: activeRow.querySelector(".client-identity small")?.textContent || ""};
    const action = button.dataset.cliAction;
    close();
    try {
      if (action === "copy_path") {
        onStatus(await copyText(client.path) ? text("路径已复制", "Path copied") : text("无法复制路径", "Could not copy path"));
        return;
      }
      const session = window.sciStationCredentialSession;
      if (!session) throw new Error(text("请从 Sci-Station 桌面窗口发起 CLI 操作", "Open Settings in the desktop app to run CLI actions."));
      const result = await requestJSON("/api/cli/action", {
        method: "POST", body: {id: client.id, action},
        headers: {"X-Sci-Station-Credential-Session": session},
      });
      if (action === "update") await onRefresh();
      onStatus(result.message || text("操作已完成", "Action completed"));
    } catch (error) {
      onStatus(error.message || text("操作失败", "Action failed"));
    }
  };
  const onOutside = (event) => { if (menu && !menu.contains(event.target)) close(); };
  const onScroll = () => close();

  list.addEventListener("contextmenu", onContextMenu);
  list.addEventListener("keydown", onKeyDown);
  document.addEventListener("keydown", onMenuKey);
  document.addEventListener("click", onClick);
  document.addEventListener("pointerdown", onOutside);
  window.addEventListener("scroll", onScroll, true);
  return () => {
    close();
    list.removeEventListener("contextmenu", onContextMenu);
    list.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("keydown", onMenuKey);
    document.removeEventListener("click", onClick);
    document.removeEventListener("pointerdown", onOutside);
    window.removeEventListener("scroll", onScroll, true);
  };
}
