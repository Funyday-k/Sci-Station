// Pure-DOM material preview and project file browser renderers (#45).
import { createActionButton } from "./dom.js";

export function renderFilePreview(host, { img, pdf, url, name }) {
  if (!host) return;
  if (img) {
    const image = document.createElement("img");
    image.className = "file-preview";
    image.src = url;
    image.alt = String(name ?? "");
    host.replaceChildren(image);
    return true;
  }
  if (pdf) {
    const frame = document.createElement("iframe");
    frame.className = "file-preview";
    frame.title = "PDF 文件预览";
    frame.src = url;
    host.replaceChildren(frame);
    return true;
  }
  return false;
}

export function renderProjectFilesList(box, { folder, files, copy }) {
  const create = createActionButton(copy("新建文本文件", "New text file"), "new-project-file", { glyph: "plus" });
  create.dataset.folder = folder;
  const list = document.createElement("div");
  list.className = "list";
  for (const path of files || []) {
    const open = createActionButton(path, "open-project-file", { id: path, kind: "menu-item search-result" });
    open.dataset.folder = folder;
    list.append(open);
  }
  if (!files?.length) {
    list.className = "empty-row";
    list.textContent = copy("目录中暂无可编辑文件", "No editable files in this folder");
  }
  box.replaceChildren(create, list);
}
