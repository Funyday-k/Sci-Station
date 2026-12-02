"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const text = (zh, en) => window.SciStationI18n?.text(zh, en) ?? zh;
  const localizedCopy = new WeakMap();
  const capabilities = new Map([
    ["round.guidance", ["为接下来的讨论轮次提供指引", "Provide guidance for upcoming discussion rounds"]],
    ["report.guidance", ["为新生成的会议报告提供指引", "Provide guidance for new meeting reports"]],
    ["code.execute", ["手动运行插件工具时执行插件代码", "Execute plugin code when you run a plugin tool"]],
    ["meeting.public_turns", ["读取当前会议议题和已公开发言", "Read the current meeting topic and public turns"]],
    ["meeting.report", ["读取当前会议议题和已完成报告", "Read the current meeting topic and finalized report"]],
  ]);
  const capabilityLabel = value => capabilities.get(value) || [`未识别的能力（${value}）`, `Unknown capability (${value})`];
  const errorMessage = error => error?.message || String(error);
  const marketError = (zh, en, error) => {
    const detail = errorMessage(error);
    return [zh + detail, en + " " + detail];
  };
  const joinCopy = (lines, separator) => [
    lines.map(([zh]) => zh).join(separator),
    lines.map(([, en]) => en).join(separator),
  ];

  function paintCopy(node, attribute, copy) {
    const value = Array.isArray(copy) ? text(...copy) : copy;
    if (attribute) node.setAttribute(attribute, value);
    else if (node.textContent !== value) node.textContent = value;
  }

  function setCopy(node, copy, attribute = "") {
    const existing = localizedCopy.get(node);
    if (existing) existing.set(attribute, copy);
    else if (Array.isArray(copy)) {
      localizedCopy.set(node, new Map([[attribute, copy]]));
      node.setAttribute("data-plugin-copy", "");
    }
    paintCopy(node, attribute, copy);
  }

  function element(tag, className, copy) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (copy !== undefined) setCopy(node, copy);
    return node;
  }

  function button(text, click, ariaLabel) {
    const node = element("button", "button secondary small", text);
    node.type = "button";
    if (ariaLabel) setCopy(node, ariaLabel, "aria-label");
    node.addEventListener("click", () => click(node));
    return node;
  }

  function option(text, value) {
    const node = element("option", "", text);
    node.value = value;
    return node;
  }

  function hasNewerVersion(next, installed) {
    if (!/^\d+\.\d+\.\d+$/.test(next) || !/^\d+\.\d+\.\d+$/.test(installed)) return false;
    const before = installed.split(".").map(Number);
    const after = next.split(".").map(Number);
    const changed = after.findIndex((number, index) => number !== before[index]);
    return changed >= 0 && after[changed] > before[changed];
  }

  function mount({ api }) {
    const results = $("plugin-market-results");
    const sourceList = $("plugin-source-list");
    const search = $("plugin-search");
    const sourceFilter = $("plugin-source-filter");
    const marketStatus = $("plugin-market-status");
    const marketRetry = $("plugin-market-retry");
    const sourceInput = $("plugin-source-url");
    const sourceStatus = $("plugin-source-status");
    const discoverTab = $("plugin-tab-discover");
    const installedTab = $("plugin-tab-installed");
    const confirmDialog = $("plugin-confirm-dialog");
    const confirmError = $("plugin-confirm-error");
    const confirmSubmit = $("plugin-confirm-submit");
    const confirmCancel = $("plugin-confirm-cancel");
    const toolsDialog = $("plugin-tools-dialog");
    const toolsOpen = $("plugin-tools-open");
    const toolSelect = $("plugin-tools-action");
    const toolStatus = $("plugin-tools-status");
    const toolRun = $("plugin-tools-run");
    const toolPreview = $("plugin-tools-result");
    const toolDownload = $("plugin-tools-download");
    const fromRound = $("plugin-tools-from");
    const toRound = $("plugin-tools-to");

    let view = null;
    let registryRequest = null;
    let marketTab = "discover";
    let pendingConfirmation = null;
    const offlineSources = new Set();
    let session = null;
    let toolsScope = null;
    let choices = [];
    let actionRequest = null;
    let saveRequest = null;
    let toolOutput = null;
    let downloadURL = "";

    function setMarketStatus(message, { error = false, retry = false } = {}) {
      setCopy(marketStatus, message);
      marketStatus.classList.toggle("plugin-error", error);
      marketRetry.hidden = !retry;
    }

    function setSourceStatus(message, error = false) {
      setCopy(sourceStatus, message);
      sourceStatus.classList.toggle("plugin-error", error);
    }

    function updateMarketControls() {
      const busy = Boolean(registryRequest);
      $("plugin-source-add").disabled = busy;
      marketRetry.disabled = busy;
      results.setAttribute("aria-busy", String(busy));
      sourceList.setAttribute("aria-busy", String(busy));
      for (const control of [...results.querySelectorAll("button"), ...sourceList.querySelectorAll("button")])
        control.disabled = busy;
      confirmCancel.disabled = busy;
      confirmSubmit.disabled = busy || Boolean(pendingConfirmation?.checks.some(check => !check.checked));
    }

    function showConfirmation({ opener, title, description, label, success, payload, capabilities = [], granted = [] }) {
      const body = $("plugin-confirm-permissions");
      const checks = [];
      const existing = capabilities.filter(value => granted.includes(value));
      const added = capabilities.filter(value => !granted.includes(value));
      body.replaceChildren();
      setCopy($("plugin-confirm-title"), title);
      setCopy($("plugin-confirm-description"), description);
      if (existing.length) {
        const list = element("ul", "plugin-confirm-list");
        list.append(...existing.map(value => element("li", "", capabilityLabel(value))));
        body.append(element("h3", "", ["继续使用的能力", "Previously granted capabilities"]), list);
      }
      if (added.length) {
        const heading = granted.length
          ? ["授权新增能力", "Grant new capabilities"]
          : ["授权插件能力", "Grant plugin capabilities"];
        body.append(element("h3", "", heading));
        for (const value of added) {
          const input = element("input");
          input.type = "checkbox";
          input.addEventListener("change", updateMarketControls);
          const label = element("label", "plugin-confirm-check");
          label.append(input, element("span", "", capabilityLabel(value)));
          body.append(label);
          checks.push(input);
        }
      }
      if (payload.action === "install" && !capabilities.length)
        body.append(element("p", "quiet", ["此版本不需要授予能力。", "This version requires no capabilities."]));
      pendingConfirmation = { opener, label, success, payload, checks };
      confirmError.hidden = true;
      setCopy(confirmError, "");
      setCopy(confirmSubmit, label);
      updateMarketControls();
      confirmDialog.showModal();
      (checks[0] || confirmCancel).focus();
    }

    function closeConfirmation() {
      if (!confirmDialog.open) return;
      const opener = pendingConfirmation?.opener;
      pendingConfirmation = null;
      confirmDialog.close();
      (opener?.isConnected ? opener : marketTab === "installed" ? installedTab : discoverTab).focus();
    }

    function install(opener, plugin, installed, source) {
      const grants = [...new Set(plugin.capabilities || [])];
      const effects = [];
      if (grants.includes("round.guidance") || grants.includes("report.guidance"))
        effects.push([
          "启用后，指引会用于所有项目接下来的讨论轮次或新报告。",
          "When enabled, guidance applies to upcoming discussion rounds or new reports in all projects.",
        ]);
      if (grants.includes("code.execute"))
        effects.push([
          "可执行工具会在你点击运行时读取工具界面列出的会议资料。",
          "The tool reads the meeting data listed in its dialog when you run it.",
        ]);
      const version = installed
        ? [
          `将从 ${installed.version} 更新至 ${plugin.version}，保留当前启用状态。`,
          `Update from ${installed.version} to ${plugin.version} and keep the current enabled state.`,
        ]
        : [`将安装并启用 ${plugin.version} 版本。`, `Install and enable version ${plugin.version}.`];
      const sourceName = [source.name, source.url].filter(Boolean).join(" · ");
      const sourceLabel = source.builtin
        ? [`${source.name}（内置来源）`, `${source.name} (Built-in catalog)`]
        : [sourceName, sourceName];
      const name = plugin.name || plugin.id;
      showConfirmation({
        opener,
        title: installed ? [`更新 ${name}`, `Update ${name}`] : [`安装 ${name}`, `Install ${name}`],
        description: joinCopy([
          version,
          [`插件 ID · ${plugin.id}`, `Plugin ID · ${plugin.id}`],
          [`作者 · ${plugin.author}`, `Author · ${plugin.author}`],
          [`来源 · ${sourceLabel[0]}`, `Source · ${sourceLabel[1]}`],
          ...effects,
        ], "\n"),
        label: installed ? ["确认更新", "Confirm update"] : ["安装并启用", "Install and enable"],
        success: installed ? ["插件已更新。", "Plugin updated."] : ["已安装并启用插件。", "Plugin installed and enabled."],
        payload: { action: "install", source_id: plugin.source_id, id: plugin.id, sha256: plugin.sha256, grants },
        capabilities: grants,
        granted: installed?.capabilities || [],
      });
    }

    function pluginCard(plugin, installed, candidate, source, sourceLabel) {
      const isInstalledTab = marketTab === "installed";
      const sameSource = installed?.source_id === plugin.source_id;
      const update = sameSource && candidate && hasNewerVersion(candidate.version, installed.version);
      const card = element("article", "plugin-card");
      const info = element("div");
      const controls = element("div", "plugin-card-actions");
      const name = plugin.name || plugin.id;
      const meta = sourceLabel.map(label => [plugin.version, plugin.author, label].filter(Boolean).join(" · "));
      info.append(element("h2", "", name), element("p", "plugin-card-meta", meta));
      if (plugin.description) info.append(element("p", "", plugin.description));
      if (plugin.capabilities?.length) {
        const details = element("details", "plugin-card-capabilities");
        const list = element("ul");
        list.append(...plugin.capabilities.map(value => element("li", "", capabilityLabel(value))));
        details.append(element("summary", "", ["查看能力", "View capabilities"]), list);
        info.append(details);
      }
      if (installed) {
        const status = [sameSource
          ? installed.enabled ? ["已启用", "Enabled"] : ["已停用", "Disabled"]
          : ["已从其他目录安装", "Installed from another catalog"]];
        if (sameSource && candidate) {
          if (update && isInstalledTab)
            status.push([`可更新至 ${candidate.version}`, `Update to ${candidate.version} available`]);
          if (candidate.version === installed.version && installed.sha256 && installed.sha256 !== candidate.sha256)
            status.push(["目录中的同版本内容有变", "Catalog content changed for this version"]);
        }
        info.append(element("p", "plugin-card-state", joinCopy(status, " · ")));
      }
      if (!installed || update) {
        const verb = update ? ["更新", "Update"] : ["安装", "Install"];
        const selected = update ? candidate : plugin;
        controls.append(button(verb, opener => install(opener, selected, installed, source), verb.map(label => `${label} ${name}`)));
      }
      if (isInstalledTab) {
        const toggle = installed.enabled ? ["停用", "Disable"] : ["启用", "Enable"];
        const toggleSuccess = installed.enabled
          ? [`${name}已停用。`, `${name} disabled.`]
          : [`${name}已启用。`, `${name} enabled.`];
        const uninstallTitle = [`卸载 ${name}`, `Uninstall ${name}`];
        const pin = { id: installed.id, source_id: installed.source_id, version: installed.version, sha256: installed.sha256 };
        controls.append(
          button(toggle, () => void runMarketMutation(
            { action: installed.enabled ? "disable" : "enable", ...pin },
            toggleSuccess,
            installedTab,
          ), toggle.map(label => `${label} ${name}`)),
          button(["卸载", "Uninstall"], opener => showConfirmation({
            opener,
            title: uninstallTitle,
            description: [
              "卸载后会移除该插件的会议工具并停止应用新指引。已有讨论轮次和报告仍保留原指引。",
              "Uninstalling removes the meeting tools and stops applying new guidance. Existing discussion rounds and reports keep their guidance.",
            ],
            label: ["确认卸载", "Confirm uninstall"],
            success: ["插件已卸载。", "Plugin uninstalled."],
            payload: { action: "uninstall", ...pin },
          }), uninstallTitle),
        );
      }
      card.append(info, controls);
      return card;
    }

    function sourceLabels(sources) {
      const count = new Map();
      for (const source of sources) {
        const name = source.name || source.id;
        count.set(name, (count.get(name) || 0) + 1);
      }
      return new Map(sources.map(source => {
        const name = source.name || source.id;
        const location = source.url || source.id;
        const qualifiers = source.builtin ? ["内置", "Built-in"] : [location, location];
        const label = count.get(name) > 1 ? qualifiers.map(value => `${name} · ${value}`) : [name, name];
        return [source.id, label];
      }));
    }

    function drawResults() {
      const installed = view?.installed || [];
      const available = view?.available || [];
      const currentTab = marketTab === "installed" ? installed : available;
      const source = sourceFilter.value;
      const query = search.value.trim().toLocaleLowerCase();
      const sources = view?.sources || [];
      const labels = sourceLabels(sources);
      const sourcesByID = new Map(sources.map(row => [row.id, row]));
      const installedByID = new Map(installed.map(row => [row.id, row]));
      const latestBySource = new Map(available.map(row => [JSON.stringify([row.source_id, row.id]), row]));
      const matches = currentTab.filter(plugin =>
        (!source || plugin.source_id === source) &&
        (!query || [plugin.name, plugin.author, plugin.description, plugin.id]
          .some(value => value?.toLocaleLowerCase().includes(query))),
      );
      results.replaceChildren();
      for (const plugin of matches) {
        const source = sourcesByID.get(plugin.source_id) || { name: plugin.source_name || plugin.source_id };
        results.append(pluginCard(
          plugin,
          installedByID.get(plugin.id),
          latestBySource.get(JSON.stringify([plugin.source_id, plugin.id])),
          source,
          labels.get(plugin.source_id) || [source.name, source.name],
        ));
      }
      if (view && !matches.length) {
        const message = query || source ? ["没有符合筛选条件的插件。", "No plugins match these filters."]
          : marketTab === "installed" ? ["尚未安装插件。", "No plugins installed."] : ["暂无可发现的插件。", "No plugins available."];
        results.append(element("p", "quiet", message));
      }
      updateMarketControls();
    }

    function drawSources() {
      sourceList.replaceChildren(...(view?.sources || []).map(source => {
        const item = element("li");
        const name = source.name || source.id;
        item.append(element("strong", "", name));
        if (source.builtin) item.append(element("span", "plugin-source-status", ["内置目录", "Built-in catalog"]));
        if (source.url) item.append(element("p", "plugin-source-url", source.url));
        if (!source.builtin) {
          const lastRefreshed = Date.parse(source.last_refreshed);
          if (Number.isFinite(lastRefreshed)) {
            const refreshed = new Date(lastRefreshed);
            const options = { dateStyle: "short", timeStyle: "short" };
            item.append(element("span", "plugin-source-status", [
              `上次刷新 ${refreshed.toLocaleString("zh-CN", options)}`,
              `Last refreshed ${refreshed.toLocaleString("en", options)}`,
            ]));
          }
          if (offlineSources.has(source.id))
            item.append(element("span", "plugin-source-status", ["刷新失败，正在显示本地缓存", "Refresh failed. Showing cached catalog."]));
          const actions = element("div", "plugin-source-actions");
          const removeTitle = [`移除 ${name}`, `Remove ${name}`];
          actions.append(
            button(["刷新", "Refresh"], () => void runMarketMutation(
              { action: "refresh", source_id: source.id },
              [`${name}已刷新。`, `${name} refreshed.`],
              sourceInput,
            ), [`刷新 ${name}`, `Refresh ${name}`]),
            button(["移除", "Remove"], opener => showConfirmation({
              opener,
              title: removeTitle,
              description: [
                `${source.url}\n目录将从市场中移除，已安装的插件保留。`,
                `${source.url}\nThe catalog will be removed from the marketplace. Installed plugins will remain available.`,
              ],
              label: ["确认移除", "Confirm removal"],
              success: ["已移除目录。", "Catalog removed."],
              payload: { action: "unsubscribe", source_id: source.id },
            }), removeTitle),
          );
          item.append(actions);
        }
        return item;
      }));
    }

    function drawFilters() {
      const previous = sourceFilter.value;
      const names = sourceLabels(view?.sources || []);
      if (marketTab === "installed") {
        for (const plugin of view?.installed || []) {
          if (!names.has(plugin.source_id)) {
            const name = plugin.source_name || plugin.source_id;
            names.set(plugin.source_id, [`${name}（目录已移除）`, `${name} (catalog removed)`]);
          }
        }
      }
      sourceFilter.replaceChildren(option(["所有目录", "All catalogs"], ""), ...Array.from(names, ([id, name]) => option(name, id)));
      sourceFilter.value = names.has(previous) ? previous : "";
    }

    function drawMarket() {
      drawFilters();
      drawSources();
      drawResults();
    }

    async function withRegistryRequest(method) {
      const request = api("/plugins", method);
      registryRequest = request;
      if (discoverTab) updateMarketControls();
      try {
        view = await request;
        if (["refresh", "unsubscribe"].includes(method?.action)) offlineSources.delete(method.source_id);
        return view;
      } finally {
        registryRequest = null;
        if (discoverTab) drawMarket();
      }
    }

    function loadRegistry() {
      return registryRequest || withRegistryRequest();
    }

    async function openMarket() {
      setMarketStatus(["正在读取插件市场…", "Loading plugin marketplace…"]);
      try {
        await loadRegistry();
        setMarketStatus("");
      } catch (error) {
        setMarketStatus(marketError("读取插件市场失败。", "Could not load the plugin marketplace.", error), { error: true, retry: true });
      }
    }

    async function runMarketMutation(payload, success, focus) {
      if (registryRequest) return;
      const refreshing = payload.action === "refresh";
      if (refreshing) setSourceStatus(["正在刷新目录…", "Refreshing catalog…"]);
      else setMarketStatus(["正在处理…", "Working…"]);
      try {
        await withRegistryRequest(payload);
        if (refreshing) setSourceStatus(success);
        else setMarketStatus(success);
      } catch (error) {
        if (refreshing) {
          offlineSources.add(payload.source_id);
          drawSources();
          setSourceStatus(marketError("刷新失败，已保留本地缓存。", "Refresh failed. The cached catalog was kept.", error), true);
        } else {
          setMarketStatus(marketError("操作未完成。", "The operation could not be completed.", error), { error: true });
        }
      } finally {
        focus.focus();
      }
    }

    function selectTab(tab) {
      marketTab = tab;
      discoverTab.setAttribute("aria-pressed", String(tab === "discover"));
      installedTab.setAttribute("aria-pressed", String(tab === "installed"));
      drawFilters();
      drawResults();
    }

    if (discoverTab) {
      window.addEventListener("sci:language", () => {
        for (const node of document.querySelectorAll("[data-plugin-copy]"))
          for (const [attribute, copy] of localizedCopy.get(node) || []) paintCopy(node, attribute, copy);
      });
      discoverTab.addEventListener("click", () => selectTab("discover"));
      installedTab.addEventListener("click", () => selectTab("installed"));
      search.addEventListener("input", drawResults);
      sourceFilter.addEventListener("change", drawResults);
      marketRetry.addEventListener("click", openMarket);
      $("plugin-source-form").addEventListener("submit", async event => {
        event.preventDefault();
        const url = sourceInput.value.trim();
        if (!url || registryRequest) return;
        setSourceStatus(["正在订阅目录…", "Subscribing to catalog…"]);
        try {
          await withRegistryRequest({ action: "subscribe", url });
          if (sourceInput.value.trim() === url) sourceInput.value = "";
          setSourceStatus(["已订阅目录。", "Catalog subscribed."]);
        } catch (error) {
          setSourceStatus(marketError("订阅目录失败。", "Could not subscribe to the catalog.", error), true);
        }
        sourceInput.focus();
      });
      confirmCancel.addEventListener("click", closeConfirmation);
      confirmDialog.addEventListener("cancel", event => {
        event.preventDefault();
        if (!registryRequest) closeConfirmation();
      });
      $("plugin-confirm-form").addEventListener("submit", async event => {
        event.preventDefault();
        const confirmation = pendingConfirmation;
        if (!confirmation || confirmSubmit.disabled) return;
        confirmError.hidden = true;
        setCopy(confirmSubmit, ["正在处理…", "Working…"]);
        try {
          await withRegistryRequest(confirmation.payload);
          closeConfirmation();
          if (confirmation.payload.action === "unsubscribe") setSourceStatus(confirmation.success);
          else setMarketStatus(confirmation.success);
        } catch (error) {
          setCopy(confirmError, marketError("操作未完成。", "The operation could not be completed.", error));
          confirmError.hidden = false;
          setCopy(confirmSubmit, confirmation.label);
          confirmSubmit.focus();
        }
      });
    }

    function clearToolResult() {
      toolOutput = null;
      if (downloadURL) URL.revokeObjectURL(downloadURL);
      downloadURL = "";
      toolPreview.textContent = "";
      toolPreview.hidden = true;
      toolDownload.removeAttribute("href");
      toolDownload.removeAttribute("aria-disabled");
      toolDownload.hidden = true;
    }

    function setToolStatus(message, error = false) {
      toolStatus.textContent = message;
      toolStatus.classList.toggle("plugin-error", error);
    }

    const publicRoundCount = record =>
      Math.max(0, (record?.rounds?.length || 0) - (record?.status === "running" ? 1 : 0));

    function paintToolControls() {
      const selection = choices[toolSelect.value];
      const readsTurns = selection?.action.input === "public_turns";
      const needsReport = selection?.action.input === "report";
      const canRun = Boolean(selection && (readsTurns || (needsReport && session?.report?.status === "ready")));
      const busy = Boolean(actionRequest || saveRequest);
      $("plugin-tools-action-label").hidden = !choices.length;
      toolSelect.hidden = !choices.length;
      $("plugin-tools-input").hidden = !selection;
      const last = publicRoundCount(session);
      $("plugin-tools-input").textContent = readsTurns
        ? last
          ? "可读取会议议题，以及所选轮次的已公开发言、席位和模型信息。留空时覆盖全部 " + last + " 个公开轮次。"
          : "可读取会议议题。已有发言公开后，也可读取发言、席位和模型信息。"
        : needsReport ? "可读取会议议题和定稿的会议报告。" : "";
      $("plugin-tools-range").hidden = !readsTurns || !last;
      fromRound.max = String(last);
      toRound.max = String(last);
      fromRound.disabled = !readsTurns || !last || busy;
      toRound.disabled = fromRound.disabled;
      toolSelect.disabled = busy;
      toolRun.hidden = !selection;
      toolRun.disabled = !canRun || busy;
      toolRun.textContent = actionRequest ? "正在运行…" : "运行工具";
      if (toolOutput?.nativeSave) toolDownload.setAttribute("aria-disabled", String(Boolean(saveRequest)));
      else toolDownload.removeAttribute("aria-disabled");
    }

    function drawToolChoices() {
      choices = [];
      const groups = [];
      for (const plugin of view?.installed || []) {
        if (!plugin.enabled) continue;
        const group = element("optgroup");
        group.label = [plugin.name, plugin.version, plugin.source_name].filter(Boolean).join(" · ");
        for (const action of plugin.actions || []) {
          if (!["public_turns", "report"].includes(action.input)) continue;
          group.append(option(action.label, String(choices.length)));
          choices.push({ plugin, action });
        }
        if (group.children.length) groups.push(group);
      }
      toolSelect.replaceChildren(...groups);
      toolSelect.value = choices.length ? "0" : "";
    }

    function describeToolAvailability() {
      const selection = choices[toolSelect.value];
      setToolStatus(!selection
        ? "当前没有可用的工具。可以在插件市场安装或启用带会议工具的插件。"
        : selection.action.input === "report" && session?.report?.status !== "ready"
          ? "会议报告生成后即可运行此工具。" : "");
    }

    async function openTools() {
      if (!session || toolsDialog.open) return;
      const scope = { id: session.id };
      toolsScope = scope;
      choices = [];
      toolSelect.value = "";
      fromRound.value = "";
      toRound.value = "";
      clearToolResult();
      paintToolControls();
      $("plugin-tools-retry").hidden = true;
      setToolStatus("正在读取已启用的插件工具…");
      toolsDialog.showModal();
      await loadTools(scope);
    }

    async function loadTools(scope) {
      try {
        await loadRegistry();
        if (toolsScope !== scope) return;
        drawToolChoices();
        paintToolControls();
        describeToolAvailability();
      } catch (error) {
        if (toolsScope !== scope) return;
        setToolStatus("读取插件工具失败。" + errorMessage(error), true);
        $("plugin-tools-retry").hidden = false;
      }
    }

    function closeTools(restoreFocus = false) {
      if (!toolsDialog.open) return;
      toolsScope = null;
      actionRequest = null;
      clearToolResult();
      toolsDialog.close();
      if (restoreFocus) toolsOpen.focus();
    }

    function updateSession(current) {
      if (session?.id !== current?.id) closeTools();
      const readinessChanged = session?.report?.status !== current?.report?.status;
      const roundsChanged = publicRoundCount(session) !== publicRoundCount(current);
      session = current;
      if (toolsDialog.open && !actionRequest && choices.length) {
        if (readinessChanged || roundsChanged) paintToolControls();
        if (readinessChanged && !downloadURL) describeToolAvailability();
      }
    }

    function outputFilename(name, extension) {
      const safe = String(name || "").replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "_");
      return safe.toLowerCase().endsWith(extension) ? safe : "plugin-result" + extension;
    }

    function showToolResult(result) {
      const markdown = result.format === "md" || result.format === "markdown";
      const extension = markdown ? ".md" : ".txt";
      const text = String(result.text ?? "");
      const filename = outputFilename(result.filename, extension);
      const format = markdown ? "markdown" : "text";
      toolOutput = { nativeSave: result.native_save === true, payload: { filename, text, format } };
      toolPreview.textContent = text;
      toolPreview.hidden = false;
      downloadURL = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
      toolDownload.href = downloadURL;
      toolDownload.download = filename;
      const typeLabel = markdown ? " Markdown" : "文本";
      toolDownload.textContent = toolOutput.nativeSave ? "保存" + typeLabel + "…" : "下载" + typeLabel;
      toolDownload.hidden = false;
    }

    if (toolsDialog) {
      toolDownload.addEventListener("click", async event => {
        const output = toolOutput;
        if (!output?.nativeSave) return;
        event.preventDefault();
        if (saveRequest) return;
        saveRequest = output;
        paintToolControls();
        setToolStatus("请选择保存位置…");
        try {
          const result = await api("/plugins/save-output", output.payload);
          if (toolOutput !== output) return;
          if (result.browser_download === true) {
            output.nativeSave = false;
            toolDownload.textContent = output.payload.format === "markdown" ? "下载 Markdown" : "下载文本";
            toolDownload.removeAttribute("aria-disabled");
            toolDownload.click();
            setToolStatus("已将文件交给浏览器下载。");
          } else if (typeof result.saved === "boolean") {
            setToolStatus(result.saved ? "文件已保存。" : "已取消保存。");
          } else {
            throw new Error("本机服务未返回保存结果。");
          }
        } catch (error) {
          if (toolOutput === output) setToolStatus("保存失败。" + errorMessage(error), true);
        } finally {
          saveRequest = null;
          if (toolsDialog.open) paintToolControls();
        }
      });

      toolsOpen.addEventListener("click", openTools);
      $("plugin-tools-close").addEventListener("click", () => closeTools(true));
      toolsDialog.addEventListener("cancel", event => {
        event.preventDefault();
        closeTools(true);
      });
      $("plugin-tools-retry").addEventListener("click", () => {
        $("plugin-tools-retry").hidden = true;
        setToolStatus("正在读取已启用的插件工具…");
        void loadTools(toolsScope);
      });
      function changedToolInput() {
        clearToolResult();
        paintToolControls();
        describeToolAvailability();
      }
      toolSelect.addEventListener("change", changedToolInput);
      fromRound.addEventListener("input", changedToolInput);
      toRound.addEventListener("input", changedToolInput);
      $("plugin-tools-form").addEventListener("submit", async event => {
        event.preventDefault();
        if (toolRun.disabled || !toolsScope) return;
        const { plugin, action } = choices[toolSelect.value];
        const payload = {
          source_id: plugin.source_id, sha256: plugin.sha256, version: plugin.version,
          plugin_id: plugin.id, action_id: action.id,
        };
        if (action.input === "public_turns") {
          const from = !fromRound.disabled && fromRound.value ? Number(fromRound.value) : null;
          const to = !toRound.disabled && toRound.value ? Number(toRound.value) : null;
          if ([from, to].some(value => value !== null && (!Number.isSafeInteger(value) || value < 1)) ||
              (from !== null && to !== null && from > to)) {
            setToolStatus("请输入有效的轮次范围，结束轮次须不小于起始轮次。", true);
            return;
          }
          if (from !== null) payload.from_round = from;
          if (to !== null) payload.to_round = to;
        }
        const scope = toolsScope;
        const request = {};
        actionRequest = request;
        clearToolResult();
        paintToolControls();
        setToolStatus("正在运行插件工具…");
        try {
          const result = await api("/sessions/" + encodeURIComponent(scope.id) + "/plugin-action", payload);
          if (actionRequest !== request) return;
          showToolResult(result);
          setToolStatus("运行完成。");
        } catch (error) {
          if (actionRequest === request) setToolStatus("运行失败。" + errorMessage(error), true);
        } finally {
          if (actionRequest === request) {
            actionRequest = null;
            paintToolControls();
          }
        }
      });
    }

    return {
      openMarket, openTools, closeTools, updateSession,
      isOpen: () => Boolean(toolsDialog?.open || confirmDialog?.open),
    };
  }

  window.RoundtablePlugins = Object.freeze({ mount });
})();
