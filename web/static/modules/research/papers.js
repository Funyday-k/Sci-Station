export function createPaperForms(E, H) {
  const {state, $, el, fragment, enc, request, refresh, button, dialog, toast, statusLabel} = E;
  const {copy, local, field, input, area, select, split, value, chosen, dialogForm, bindForm, done, getFormEpoch} = H;

  function attachProjectBoxes(paper, creating) {
    if (!state.projects.length) return "";
    const selected = paper?.project_ids || (creating && state.project ? [state.project.id] : []),
      core = paper?.core_project_ids || [];
    const choices = state.projects.map(project => {
      const id = enc(project.id), link = paper?.project_links?.[project.id] || {};
      return el("div", {"data-paper-project": true},
        el("div", {class: "project-choice"},
          el("label", {class: "check"},
            el("input",
              {type: "checkbox", "data-checkbox-role": "selection", name: "project_ids", value: project.id, checked: selected.includes(project.id)}),
            project.name),
          el("label", {class: "check"},
            el("input",
              {type: "checkbox", "data-checkbox-role": "selection", name: "core_project_ids", value: project.id, checked: core.includes(project.id)}),
            copy("核心文献", "Core paper"))),
        el("details", {}, el("summary", {}, copy(`${project.name}的阅读安排`, `Reading plan for ${project.name}`)),
          el("fieldset", {disabled: !(selected.includes(project.id) || core.includes(project.id))},
            el("label", {class: "check"},
              el("input", {type: "checkbox", role: "switch", name: "pinned-" + id, checked: link.is_pinned}),
              local("sidebarPin", "置顶", "Pin")),
            el(
              "div", {class: "split"}, field(copy("排序序号", "Sort order"), input("order-" + id, link.sort_order, {
                type: "number",
                step: "1",
                min: "-9007199254740991",
                max: "9007199254740991",
                placeholder: "可留空，较小值优先"
              })),
              field(copy("文献文件夹", "Paper folder"),
                input("folder-" + id, link.folder_path, {maxlength: "512", placeholder: "例如：理论/散射"}))),
            field(copy("研究用途", "Research use"),
              input("purpose-" + id, link.use_for?.join(", "), {placeholder: "例如：比较方法，核对推导"})))));
    });
    return el("fieldset", {class: "file-drop"}, el("legend", {}, copy("收录到项目", "Add to projects")),
      el("div", {class: "project-choices"}, choices));
  }

  function paperImportError(error) {
    if (error.code === "invalid_paper_identifier") return copy(
      "请输入文章网址、PDF 链接、DOI、arXiv 编号或 INSPIRE 链接。",
      "Enter an article URL, PDF link, DOI, arXiv ID or INSPIRE link.");
    if (error.code === "invalid_paper_pdf") return copy("请选择有效的 PDF 文件。", "Choose a valid PDF file.");
    return error.message;
  }

  function paperImportSources() {
    return el("div", {class: "paper-import-sources"},
      field(local("paperImportLink", "文献链接或标识符", "Paper link or identifier"),
        area("identifiers", "",
          {rows: "2", "aria-describedby": "paper-link-help", placeholder: "https://… / DOI / arXiv"})),
      el("p", {class: "form-help", id: "paper-link-help"},
        copy("可粘贴文章网址、PDF 链接、DOI、arXiv 编号或 INSPIRE 链接。批量导入时每行一个。",
          "Paste an article URL, PDF link, DOI, arXiv ID or INSPIRE link. For a batch, use one per line.")),
      el("div", {class: "paper-import-or", "aria-hidden": "true"}, copy("或", "or")),
      el("div", {class: "file-drop paper-file-source"},
        field(local("paperImportFile", "本地 PDF", "Local PDF"), el("input", {
          type: "file",
          name: "pdf",
          accept: ".pdf,application/pdf",
          multiple: true,
          "aria-describedby": "paper-file-help"
        })),
        el("p", {class: "form-help", id: "paper-file-help"},
          copy("选择或拖入一份或多份 PDF。", "Choose or drop one or more PDFs.")),
        el("button", {type: "button", class: "button ghost small", "data-clear-pdf": true, hidden: true},
          copy("清除文件选择", "Clear file selection"))),
      el("p", {class: "form-help", "data-paper-source-status": true, role: "status"}));
  }

  function setPaperFiles(form, files) {
    const inputEl = form.elements.pdf;
    inputEl.files = files;
    inputEl.dispatchEvent(new Event("change", {bubbles: true}));
  }

  function paperForm(p = null, {files = null, focus = "identifiers"} = {}) {
    const edit = Boolean(p);
    const base = edit ? "papers/" + enc(p.id) : "papers";
    const originalValues = new Map();
    const bibliographicFields = fragment(field(copy("题名", "Title"), input("title", p?.title, {
      required: edit,
      maxlength: 1000,
      placeholder: copy("可从文件名或在线元数据获取", "Can be filled from the file or online metadata")
    })),
      el("div", {class: "split"}, field("DOI", input("doi", p?.doi, {placeholder: "10.…"})),
        field(copy("arXiv 编号", "arXiv ID"), input("arxiv", p?.arxiv, {placeholder: "2404.10066"}))),
      field(copy("原文链接", "Source URL"), input("url", p?.url, {type: "url", placeholder: "https://…"})));
    const readingFields = fragment(
      field(copy("作者", "Authors"),
        edit ? area("authors", p.authors?.join("\n"), {placeholder: copy("每行一位作者", "One author per line")}) :
               input("authors", "", {placeholder: copy("多位作者用逗号分隔", "Separate authors with commas")})),
      el("div", {class: "split"},
        field(copy("年份", "Year"), input("year", p?.year || "", {type: "number", min: "1", max: "9999"})),
        field(copy("阅读状态", "Reading status"),
          select("status",
            Object.entries({unread: statusLabel.unread, reading: statusLabel.reading, read: statusLabel.read}),
            p?.status || "unread"))),
      field(copy("标签", "Tags"),
        edit ? area("tags", p.tags?.join("\n"), {placeholder: copy("每行一个标签", "One tag per line")}) :
               input("tags", "", {placeholder: copy("用逗号分隔", "Separate tags with commas")})),
      E.library.collectionField(p), field(copy("摘要", "Abstract"), area("abstract", p?.abstract)));
    const editDetails = () =>
      fragment(el("details", {open: true},
                 el("summary", {}, copy("元数据与阅读状态", "Metadata and reading status")), readingFields,
                 el("div", {class: "split"},
                   field(copy("评分（0–5）", "Rating (0–5)"),
                     input("rating", p.rating || 0, {type: "number", min: "0", max: "5"})),
                   field(copy("优先级（0–5）", "Priority (0–5)"),
                     input("priority", p.priority || 0, {type: "number", min: "0", max: "5"}))),
                 field(copy("BibTeX 引用键", "BibTeX citation key"), input("citekey", p.citekey)),
                 field(copy("参考文献", "References"),
                   area("references", p.references?.join("\n"),
                     {placeholder: "每行一条，可填写引用文本、DOI、arXiv 编号或 BibTeX 引用键"}))),
        E.library.metadataFields(p), attachProjectBoxes(p, false),
        button(copy("引用文献", "Cite paper"), "show-citation", {id: p.id, kind: "button ghost small"}),
        button(local("menuExportBibTeX", "导出 BibTeX", "Export BibTeX"), "export-paper-bibtex",
          {id: p.id, kind: "button ghost small"}),
        p.project_ids?.includes(state.project?.id) ? button(copy("从当前项目移除", "Remove from Current Project"),
                                                       "confirm-paper-unlink", {id: p.id, kind: "button danger small"}) :
                                                     "");
    const importDetails = () => fragment(
      el("details", {class: "paper-import-settings"},
        el("summary", {},
          local("paperImportOptions", "导入选项", "Import options") +
            (state.project ? " · " + state.project.name : "")),
        el("label", {class: "check"}, el("input", {type: "checkbox", role: "switch", name: "lookup_metadata", checked: true}),
          copy("查询在线元数据", "Look up online metadata")),
        el("label", {class: "check"}, el("input", {type: "checkbox", role: "switch", name: "fetch_pdf"}),
          copy("同时下载在线 PDF", "Also download the online PDF")),
        el("label", {class: "check", hidden: true, "data-link-fallback": true},
          el("input", {type: "checkbox", role: "switch", name: "allow_link_only"}),
          copy("PDF 无法下载或阅读时仅保存链接", "Save the link if the PDF cannot be downloaded or read")),
        bibliographicFields, readingFields, attachProjectBoxes(null, true)),
      el("button", {type: "button", class: "button secondary", "data-import-preview-button": true},
        copy("预览文献", "Preview paper")),
      el("p", {"data-import-preview": true, role: "status"}),
      el("ul", {"data-import-results": true, "aria-live": "polite"}));
    const title = local("paperImportTitle", "导入文献", "Import papers");
    dialog(edit ? copy("编辑文献", "Edit paper") : title,
      dialogForm(edit ? {"data-library-paper": p.id} : {"data-paper-intake": true},
        edit ? fragment(bibliographicFields, editDetails()) : fragment(paperImportSources(), importDetails()),
        edit ? copy("保存更改", "Save changes") : title, {deletion: edit ? "paper:" + p.id : ""}),
      {wide: true});
    const completed = new Set();
    const outcomes = new Map();
    function changed(f, name) {
      const node = f.elements.namedItem(name);
      const previous = originalValues.get(name);
      return node?.type === "checkbox" ? node.checked !== previous : node?.value !== previous;
    }

    function paperBody(f) {
      const textList = edit ? E.library.lines : split;
      const body = {
        title: value(f, "title"),
        doi: value(f, "doi"),
        arxiv: value(f, "arxiv"),
        url: value(f, "url"),
        authors: textList(value(f, "authors")),
        tags: textList(value(f, "tags")),
        collection_id: value(f, "collection_id"),
        abstract: value(f, "abstract"),
        year: Number(value(f, "year")) || 0,
        status: value(f, "status"),
        project_ids: chosen(f, "project_ids"),
        core_project_ids: chosen(f, "core_project_ids")
      };
      if (edit) {
        // The form only offers active projects. Memberships outside this form
        // (for example, an archived project) cannot be changed by this edit.
        const visible = new Set([...f.querySelectorAll('input[name="project_ids"]')].map(item => item.value));
        for (const key of ["project_ids", "core_project_ids"]) {
          const hidden = (p[key] || []).filter(projectID => !visible.has(projectID));
          body[key] = [...new Set([...hidden, ...body[key]])];
        }
      }
      body.project_ids = [...new Set([...body.project_ids, ...body.core_project_ids])];
      const links = {};
      for (const project of state.projects) {
        if (!body.project_ids.includes(project.id)) continue;
        const id = enc(project.id);
        const order = value(f, "order-" + id);
        const link = {
          is_pinned: Boolean(f.elements.namedItem("pinned-" + id)?.checked),
          sort_order: order === "" ? null : Number(order),
          folder_path: value(f, "folder-" + id),
          use_for: split(value(f, "purpose-" + id))
        };
        if (edit) {
          const keys = {is_pinned: "pinned-", sort_order: "order-", folder_path: "folder-", use_for: "purpose-"};
          const patch = Object.fromEntries(Object.entries(link).filter(([key]) => changed(f, keys[key] + id)));
          if (Object.keys(patch).length) links[project.id] = patch;
        } else if (link.is_pinned || order !== "" || link.folder_path || link.use_for.length) {
          links[project.id] = link;
        }
      }
      if (Object.keys(links).length) body.project_links = links;
      return body;
    }

    function importIdentifiers(f) {
      const raw = value(f, "identifiers")
        .replace(/(^|[\s,;])(arxiv|doi|inspire)\s*:\s*/gi, "$1$2:")
        .replace(/(^|[\s,;])arxiv[ \t]+(?=\d{4}\.)/gi, "$1arXiv:");
      // A comma or semicolon inside a URL or DOI can be part of the identifier.
      const values = raw.split(/[,，;；]\s+|\s+|[,，;；](?=https?:\/\/|(?:arxiv|doi|inspire):|10\.\d{4,9}\/|\d{4}\.\d{4,5})/i);
      return [...new Set(values.filter(Boolean))];
    }

    const sourceConflict = () => copy("请清除文件选择或删除链接，再分别导入。", "Clear the file selection or remove the links, then import each source separately.");

    function importItems(f) {
      const filesList = [...(f.elements.pdf?.files || [])];
      const targets = importIdentifiers(f);
      if (filesList.length && targets.length) throw Error(sourceConflict());
      return filesList.length ? filesList : targets.length ? targets : [null];
    }

    function drawImportResults(f, items) {
      const batch = items.some(item => outcomes.has(item)) ? items.filter(Boolean) : [];
      f.querySelector("[data-import-results]").replaceChildren(...batch.map(item => {
        const entry = document.createElement("li");
        entry.textContent = (item.name || item) + " · " + (outcomes.get(item) || copy("等待导入", "Waiting to import"));
        return entry;
      }));
    }

    function importPayload(f, item, multiple) {
      const body = paperBody(f);
      const file = item && typeof item !== "string";
      if (!item && !body.title && !body.doi && !body.arxiv && !body.url) {
        throw Error(copy("请粘贴文献链接或标识符，或选择本地 PDF。", "Paste a paper link or identifier, or choose a local PDF."));
      }
      if (multiple) {
        for (const key of ["title", "doi", "arxiv", "url", "authors", "year", "abstract"]) delete body[key];
      }
      if (file) {
        const payload = new FormData();
        payload.append("file", item);
        payload.append("metadata", JSON.stringify(body));
        return payload;
      }
      if (typeof item === "string") {
        for (const key of ["doi", "arxiv", "url"]) delete body[key];
        body.identifier = item;
      }
      body.fetch_pdf = Boolean(f.elements.fetch_pdf?.checked);
      body.allow_link_only = body.fetch_pdf && Boolean(f.elements.allow_link_only?.checked);
      body.skip_metadata_lookup = !f.elements.namedItem("lookup_metadata")?.checked;
      return body;
    }

    const form = bindForm(async (f, token) => {
      const items = edit ? [] : importItems(f);
      if (items.length > 1) {
        const pending = items.filter(item => !completed.has(item));
        if (!pending.length) {
          done(token);
          return;
        }
        const identifiers = f.elements.namedItem("identifiers");
        const submissions = pending.map(item => [item, importPayload(f, item, true)]);
        f.elements.pdf.disabled = true;
        identifiers.disabled = true;
        try {
          for (const [item, payload] of submissions) {
            if (!f.closest("dialog")?.open || token !== getFormEpoch()) break;
            outcomes.set(item, copy("正在导入", "Importing"));
            drawImportResults(f, items);
            try {
              const record = await request("papers", {method: "POST", body: payload});
              const warning = [record.import_warning, record.metadata_warning].filter(Boolean).join(" · ");
              outcomes.set(item, copy("已入库", "Imported") + " · " + record.title + (warning ? " · " + warning : ""));
              completed.add(item);
            } catch (err) {
              outcomes.set(item, paperImportError(err));
            }
            drawImportResults(f, items);
          }
        } finally {
          f.elements.pdf.disabled = false;
          identifiers.disabled = false;
        }
        const missing = items.length - completed.size;
        f.querySelector("[data-status]").textContent = copy("已入库", "Imported") + " " + completed.size + " / " + items.length;
        f.querySelector("[type=submit]").textContent = missing ?
          (typeof items[0] === "string" ? copy("重试未成功的标识符", "Retry failed links") : copy("重试未成功的文件", "Retry failed files")) :
          copy("完成", "Done");
        await refresh();
        return;
      }
      let record;
      if (edit) {
        const body = Object.assign(paperBody(f), {
          revision: p.revision,
          citekey: value(f, "citekey"),
          rating: Number(value(f, "rating")),
          priority: Number(value(f, "priority")),
          references: value(f, "references").split(/\r?\n/).map(line => line.trim()).filter(Boolean),
          ...E.library.metadataPayload(f)
        });
        const readingChoicesChanged = name =>
          [...f.querySelectorAll('input[name="' + name + '"]')].some(opt => opt.checked !== opt.defaultChecked);
        const membershipChanged = readingChoicesChanged("project_ids") || readingChoicesChanged("core_project_ids");
        for (const key of Object.keys(body)) {
          if (key === "revision" || key === "project_links") continue;
          const membership = key === "project_ids" || key === "core_project_ids";
          if (!(membership ? membershipChanged : changed(f, key))) delete body[key];
        }
        if (Object.keys(body).length === 1) {
          done(token);
          return;
        }
        record = await E.library.saveMetadata(base, p, body);
      } else {
        try {
          record = await request(base, {method: "POST", body: importPayload(f, items[0], false)});
        } catch (error) {
          throw Error(paperImportError(error));
        }
      }
      done(token);
      await refresh();
      const warning = [record?.import_warning, record?.metadata_warning].filter(Boolean).join(" · ");
      toast(warning ? copy("文献已导入", "Paper imported") + " · " + warning :
        edit ? copy("文献已更新", "Paper updated") : copy("文献已导入", "Paper imported"));
    });
    if (edit) {
      for (const node of form.elements) {
        if (node.name) originalValues.set(node.name, node.type === "checkbox" ? node.checked : node.value);
      }
    } else {
      const identifiers = form.elements.namedItem("identifiers");
      const preview = form.querySelector("[data-import-preview]");
      const previewButton = form.querySelector("[data-import-preview-button]");
      const clearFiles = form.querySelector("[data-clear-pdf]");
      const sourceStatus = form.querySelector("[data-paper-source-status]");
      let previewEpoch = 0;
      function resetPreview() {
        previewEpoch++;
        preview.textContent = "";
      }
      function syncInputs() {
        const filesCount = form.elements.pdf.files.length;
        const targets = importIdentifiers(form).length;
        for (const name of ["title", "doi", "arxiv", "url", "authors", "year", "abstract"]) {
          form.elements.namedItem(name).disabled = filesCount > 1 || targets > 1 ||
            (targets > 0 && ["doi", "arxiv", "url"].includes(name));
        }
        form.elements.fetch_pdf.disabled = filesCount > 0;
        form.elements.namedItem("lookup_metadata").disabled = filesCount > 0;
        form.querySelector("[data-link-fallback]").hidden = filesCount > 0 || !form.elements.fetch_pdf.checked;
        clearFiles.hidden = !filesCount;
        sourceStatus.textContent = filesCount && targets ? sourceConflict() : "";
        previewButton.textContent = Math.max(filesCount, targets) > 1 ? copy("预览首篇文献", "Preview first paper") :
          copy("预览文献", "Preview paper");
      }
      function resetBatch() {
        let items = [];
        try {
          items = importItems(form);
        } catch {}
        for (const item of outcomes.keys()) {
          if (!items.includes(item)) {
            completed.delete(item);
            outcomes.delete(item);
          }
        }
        drawImportResults(form, items);
        form.querySelector("[data-error]").textContent = "";
        form.querySelector("[data-status]").textContent = "";
        form.querySelector("[type=submit]").textContent = title;
        resetPreview();
        syncInputs();
      }
      form.elements.pdf.addEventListener("change", resetBatch);
      clearFiles.addEventListener?.("click", () => {
        if (form.dataset.pending) return;
        form.elements.pdf.value = "";
        resetBatch();
        form.elements.pdf.focus();
      });
      identifiers.addEventListener("input", resetBatch);
      form.elements.fetch_pdf.addEventListener("change", syncInputs);
      form.addEventListener("change", resetPreview);
      form.addEventListener("input", resetPreview);
      previewButton.addEventListener?.("click", async () => {
        if (form.dataset.pending || !form.reportValidity()) return;
        const epoch = ++previewEpoch;
        preview.textContent = copy("正在预览…", "Preparing preview…");
        previewButton.disabled = true;
        try {
          const items = importItems(form);
          const body = importPayload(form, items[0], items.length > 1);
          const data = await request("papers/preview", {method: "POST", body});
          if (epoch !== previewEpoch) return;
          preview.textContent = [
            data.title, data.authors?.join(", "), data.year, data.metadata_source,
            data.doi, data.arxiv, data.inspire_id && "INSPIRE " + data.inspire_id, data.url,
            data.existing_title && copy("复用文献库中的《" + data.existing_title + "》", "Reuse library paper “" + data.existing_title + "”"),
            items.length > 1 && copy("已选 " + items.length + " 篇，预览首篇", "Preview of the first of " + items.length + " papers"),
            data.metadata_warning
          ].filter(Boolean).join(" · ");
        } catch (err) {
          if (epoch === previewEpoch) preview.textContent = paperImportError(err);
        } finally {
          previewButton.disabled = false;
        }
      });
      form.addEventListener("invalid", event => {
        const settings = event.target.closest(".paper-import-settings");
        if (settings) settings.open = true;
      }, true);
      if (files?.length) setPaperFiles(form, files);
      else syncInputs();
      form.elements.namedItem(focus)?.focus?.();
    }
    form.addEventListener("change", event => {
      if (!["project_ids", "core_project_ids"].includes(event.target.name)) return;
      const group = event.target.closest("[data-paper-project]");
      group.querySelector("fieldset").disabled = !group.querySelector('.project-choice input:checked');
    });
  }

  function paperDropTarget(event) {
    if (!Array.from(event.dataTransfer?.types || []).includes("Files")) return null;
    return event.target.closest?.("[data-paper-intake]") ||
      (state.view === "papers" && !$("modal").open ? event.target.closest?.("#main") : null);
  }

  document.addEventListener("dragover", event => {
    const target = paperDropTarget(event);
    if (!target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = target.dataset.pending ? "none" : "copy";
    if (!target.dataset.pending) target.dataset.paperDragging = "";
  });
  document.addEventListener("dragleave", event => {
    const target = event.target.closest?.("[data-paper-dragging]");
    if (target && !target.contains(event.relatedTarget)) delete target.dataset.paperDragging;
  });
  document.addEventListener("drop", event => {
    const target = paperDropTarget(event);
    if (!target) return;
    event.preventDefault();
    delete target.dataset.paperDragging;
    const files = event.dataTransfer.files;
    if (!files.length || target.dataset.pending) return;
    if (target.matches("[data-paper-intake]")) setPaperFiles(target, files);
    else paperForm(null, {files, focus: "pdf"});
  });

  return {paperForm};
}
