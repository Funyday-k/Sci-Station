"use strict";

// Run from the source checkout corresponding to the given app bundle. The
// shared WK driver links this source into a separate, disposable native copy.
// node tests/smoke/macos/workstation-workbench-smoke.cjs /path/to/Sci-Station.app /tmp/evidence [baseline|--short-display]
const assert = require("node:assert/strict");
const {mkdir, mkdtemp, realpath, rm, writeFile} = require("node:fs/promises");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {buildNativeFixture, webkitDriver, listen, closeServer, enableExternalMagpieFixture, fixtureHome,
  launch, eventually, localGateway, sourcePDF} = require("./workstation-workflow-smoke.cjs");

const title = "Solar capture with orbital precession and velocity-dependent dark-matter scattering";
const projectName = "Solar capture and orbital transport across long-baseline numerical ensembles";
const otherName = "Gamma-ray response for atmospheric Cherenkov telescope observations";
const taskName = "Check the low-velocity interpolation against the published solar model";
const reasoningModel = "external-magpie/fixture/first";
const automaticModel = "external-magpie/fixture/second";
const reasoningLevels = ["low", "medium", "high"];
const routes = {
  home: '[data-workspace-nav] [data-section="home"]',
  projects: '[data-workspace-nav] [data-section="projects"]',
  library: '[data-workspace-nav] [data-section="library"]',
  lab: '[data-workspace-nav] [data-section="lab"]',
  settings: '[data-workspace-settings] [data-section="settings"]'
};

async function seed(app) {
  const project = await app.request("/api/research/projects", "POST", {name:projectName}, 201);
  const other = await app.request("/api/research/projects", "POST", {name:otherName}, 201);
  const attach = async (paperTitle, authors, entry, index) => {
    const form = new FormData();
    form.append("metadata", JSON.stringify({title:paperTitle, authors, year:2025, project_ids:[entry.id]}));
    const pdf = sourcePDF().toString("latin1").replace("First page", "Paper 000" + index);
    form.append("file", new Blob([Buffer.from(pdf,"latin1")], {type:"application/pdf"}), "example.pdf");
    return app.request("/api/research/papers", "POST", form, 201);
  };
  const paper = await attach(title, ["A. Chen", "M. Patel"], project, 1);
  await attach("Solar capture benchmarks in the optically thin regime", ["L. Rivera"], project, 2);
  await attach("A reproducible calibration study of imaging air Cherenkov telescopes", ["D. Kim"], other, 3);
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map(value => String(value).padStart(2, "0")).join("-");
  await app.request("/api/research/projects/" + project.id + "/tasks", "POST", {
    title:taskName, dueDate:date, dueTime:"14:30"
  }, 201);
  return {project, other, paper};
}

async function fixture(source, base) {
  const gateway = await localGateway({reasoningLevels:{"fixture/first":reasoningLevels}});
  const mailbox = path.join(base, "driver");
  const dataDir = path.join(base, "workspace");
  try {
    const spec = path.join(base, "Fixture.app", "Contents", "Resources", "sci-station.agent.js");
    await mkdir(path.dirname(spec), {recursive:true});
    await writeFile(spec, "// Local model catalog fixture.\n");
    const env = await fixtureHome(base, gateway.port, spec);
    await enableExternalMagpieFixture(dataDir, gateway.port);
    const binary = await buildNativeFixture(source, base);
    const probe = await listen();
    const port = probe.address().port;
    await closeServer(probe);
    const browser = await webkitDriver(mailbox);
    const app = await launch(binary, port, dataDir, {
      // Preserve the classic Living UI Kit and workspace contracts even after a local Vite build.
      ...env, SCI_STATION_MODERN_UI: "0", TMPDIR:base + "/", SCI_STATION_WORKFLOW_DRIVER_DIR:mailbox, SCI_STATION_DEV_UI_KIT:"1"
    }, "app", browser.quit, {PATH:"/usr/bin:/bin:/opt/homebrew/bin", LANG:"en_US.UTF-8", NO_PROXY:"127.0.0.1,localhost"});
    return {browser, app, gateway, dataDir, defaultDir:path.join(env.SCI_STATION_WORKSPACE_REGISTRY, "Data")};
  } catch (error) {
    await closeServer(gateway.server);
    throw error;
  }
}

async function run({app, browser, gateway, dataDir, defaultDir}, output, {baseline, wideHeight}) {
  const {ui} = browser;
  const {project, other, paper} = await seed(app);
  const report = [];
  const snapshot = file => ui.screenshot(path.join(output, file + ".png"));
  const wait = (check, label, timeout = 8000) => eventually(check, label, timeout);
  const loaded = () => ui.visible('#main[aria-busy="false"]');
  const visible = selector => ui.evaluate(selector => {
    const el = document.querySelector(selector);
    const r = el?.getBoundingClientRect();
    return Boolean(r?.width && r.height && r.left >= 0 && r.right <= innerWidth && r.bottom > 0 && r.top < innerHeight);
  }, selector);
  const navigate = async section => {
    const selector = routes[section];
    if (!await visible("#workspace-sidebar")) await ui.click("#workspace-nav-toggle");
    await ui.evaluate(selector => document.querySelector(selector).scrollIntoView({block:"nearest"}), selector);
    await wait(() => visible(selector), "visible " + section + " navigation");
    await ui.click(selector);
  };
  const resize = async (width, height) => {
    const display = await browser.native({viewport:{width,height}});
    const viewport = () => ui.evaluate(() => ({width:innerWidth,height:innerHeight,state:document.visibilityState}));
    report.push({requested:[width,height], ...display, measured:await viewport()});
    await wait(async () => {
      const measured = await viewport();
      report.at(-1).measured = measured;
      return measured.width === width && measured.height === height && measured.state === "visible";
    }, `foreground WKWebView at ${width}×${height}`);
  };
  function check(expectation, passed, detail) {
    report.push({expectation, passed:Boolean(passed), detail});
    console.log((passed ? "PASS " : "GAP ") + expectation);
  }
  const open = async url => { await ui.navigate(new URL(url, app.origin).href); };

  async function checkDashboard(label, widgetIDs, withCalendar = false) {
    const layout = await ui.evaluate(ids => {
      const measure = element => {
        const rect = element?.getBoundingClientRect();
        return rect && {left:rect.left, right:rect.right, top:rect.top, bottom:rect.bottom, height:rect.height};
      };
      const widget = id => {
        const node = document.querySelector(`[data-dashboard-widget="${id}"]`);
        const rect = measure(node?.querySelector(":scope > .panel"));
        return rect && {...rect, compact: node?.dataset.compactEmpty === "true"};
      };
      const compactAI = document.querySelector('[data-dashboard-widget="ai_review"][data-compact-empty="true"] > .panel');
      return {
        cards: ids.map(widget),
        calendar: widget("calendar"),
        compactAI: compactAI ? measure(compactAI) : null,
        summary: measure(document.querySelector(".dashboard-overview-summary [data-dashboard-widget='project_status'] > .panel")),
        quickAdd: measure(document.querySelector(".dashboard-quick-add")),
        grid: measure(document.querySelector(".dashboard-grid"))
      };
    }, widgetIDs);
    const {cards, calendar, compactAI, summary, quickAdd, grid} = layout;
    if (summary) {
      check(label + " summary strip sits above primary work area and Quick add", Boolean(summary && (!grid || summary.bottom <= grid.top + 1) &&
        (!quickAdd || summary.bottom <= quickAdd.top + 1)), layout);
    } else {
      const aligned = cards.every((box, index) => box && Math.abs(box.top - cards[0].top) <= 1 &&
        (box.compact || Math.abs(box.bottom - cards[0].bottom) <= 1) && (index === 0 || box.left > cards[index - 1].right));
      check(label + " cards share top edges and full cards share bottom edges", aligned, layout);
    }
    if (compactAI) {
      check(label + " empty AI Review renders as a compact status row", compactAI.height <= 56, compactAI);
    }
    if (withCalendar) {
      check(label + " calendar spans the dashboard width", calendar && grid &&
        Math.abs(calendar.left - grid.left) <= 1 && Math.abs(calendar.right - grid.right) <= 1, {calendar,grid});
    }
  }

  async function checkDashboardPreferences() {
    const button = action => `[data-dashboard-control="${action}"]`;
    const onWidget = (id, action) => `[data-dashboard-option="${id}"] ${button(action)}`;
    const calendar = '[data-dashboard-widget="calendar"]';
    const first = '.dashboard-grid > :first-child';
    await ui.click(button("edit"));
    await ui.click(onWidget("active_projects", "up"));
    await ui.set(onWidget("calendar", "size"), "small");
    await ui.click(button("edit"));
    await open("/research");
    await loaded();
    await ui.visible("#dashboard-view");
    const saved = await ui.evaluate(([calendar,first]) => ({
      small:document.querySelector(calendar)?.classList.contains("dashboard-small"),
      first:document.querySelector(first)?.dataset.dashboardWidget
    }), [calendar,first]);
    check("Home keeps widget size and order after reopening", saved.small && saved.first === "active_projects", saved);
    await ui.click(button("edit"));
    await ui.click(button("reset"));
    await ui.click(button("edit"));
  }

  const globalSidebar = "#workspace-sidebar";
  const historySidebar = "#workspace-session-sidebar";
  const historyToggle = "#workspace-session-toggle";
  async function checkStudioResources(label, loaded, absent) {
    const paths = await ui.evaluate(() => {
      performance.setResourceTimingBufferSize(1000);
      return performance.getEntriesByType("resource").map(entry => new URL(entry.name).pathname);
    });
    for (const name of loaded) assert.ok(paths.includes("/static/" + name), label + " did not load " + name);
    for (const name of absent) assert.ok(!paths.includes("/static/" + name), label + " eagerly loaded " + name);
  }
  async function checkAIShell(mode, compact, content) {
    const view = compact ? "Narrow" : "Wide";
    const newControl = mode === "roundtable" ? "#new-session" : "#lab-new-thread";
    const geometry = () => ui.evaluate(([content, newControl]) => {
      const rect = selector => {
        const r = document.querySelector(selector)?.getBoundingClientRect();
        return r && {left:r.left, right:r.right, top:r.top, bottom:r.bottom, width:r.width, height:r.height};
      };
      const modes = document.getElementById("workspace-ai-modes");
      const pane = document.getElementById("workspace-session-sidebar");
      const toggle = document.getElementById("workspace-session-toggle");
      return {
        bar:rect(".workspace-bar"), modes:rect("#workspace-ai-modes"), workspace:rect(".workspace-region"),
        primary:rect("#workspace-sidebar"), history:rect("#workspace-session-sidebar"),
        active:modes?.querySelector('[aria-current="page"]')?.dataset.aiMode,
        modeLabels:[...modes.querySelectorAll("[data-ai-mode]")].every(link => link.textContent.trim() && link.querySelector("svg")),
        scope:document.getElementById("ai-session-scope")?.textContent.trim(),
        title:document.getElementById("ai-session-title")?.textContent.trim(),
        distinct:Boolean(pane.querySelector(content) && !document.querySelector("#workspace-sidebar " + content)),
        hidden:pane.hidden, inert:pane.inert, expanded:toggle.getAttribute("aria-expanded"),
        topbarToggle:Boolean(toggle.closest(".workspace-bar")),
        titleID:pane.getAttribute("aria-labelledby"),
        focus:document.activeElement?.id,
        labels:[newControl, "#workspace-session-close", "#workspace-session-toggle"].map(selector => {
          const control = document.querySelector(selector);
          return control?.getAttribute("aria-label") && control?.getAttribute("title");
        }),
        horizontalOverflow:document.documentElement.scrollWidth > innerWidth || pane.scrollWidth > pane.clientWidth + 1
      };
    }, [content, newControl]);
    await ui.visible(`#workspace-ai-modes [data-ai-mode="${mode}"][aria-current="page"]`);
    await ui.visible("#ai-session-title");
    const closed = await geometry();
    check(`${view} ${mode} starts with shared title, scope and collapsed history`,
      closed.active === mode && closed.title && closed.scope && closed.modeLabels && closed.hidden && closed.inert &&
      closed.expanded === "false" && closed.distinct && closed.labels.every(Boolean) &&
      closed.titleID === "ai-conversations-title" &&
      closed.modes.width > 0 && closed.modes.top >= closed.bar.top - 1 && closed.modes.bottom <= closed.bar.bottom + 1 &&
      !closed.horizontalOverflow, closed);
    check(`${view} ${mode} exposes the history toggle in the top bar`,
      closed.topbarToggle && await reachable(historyToggle), closed);
    await ui.click(historyToggle);
    await wait(() => visible(historySidebar), `${view} ${mode} history opens`);
    const opened = await geometry();
    check(`${view} ${mode} history fits its navigation column`, opened.expanded === "true" && !opened.inert &&
      !opened.horizontalOverflow && (compact ? !await visible(globalSidebar) &&
        Math.abs(opened.history.left) <= 1 &&
        Math.abs(opened.workspace.left - closed.workspace.left) <= 1 &&
        Math.abs(opened.workspace.width - closed.workspace.width) <= 1 :
        Math.abs(opened.primary.right - opened.history.left) <= 1 &&
        Math.abs(opened.history.right - opened.workspace.left) <= 1), opened);
    await snapshot(`10d-${mode}-history-${view.toLowerCase()}`);
    await ui.click("#workspace-session-close");
    await wait(async () => (await geometry()).hidden, `${view} ${mode} history close button`);
    check(`${view} ${mode} history close restores focus`, (await geometry()).focus === "workspace-session-toggle");
    await ui.click(historyToggle);
    await wait(() => visible(historySidebar), `${view} ${mode} history reopens`);
    await ui.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true,cancelable:true})));
    await wait(async () => (await geometry()).hidden, `${view} ${mode} history closes with Escape`);
    check(`${view} ${mode} Escape restores history toggle focus`, (await geometry()).focus === "workspace-session-toggle");
  }

  async function checkNewChat(label) {
    const layout = await ui.evaluate(() => {
      const bounds = selector => {
        const r = document.querySelector(selector)?.getBoundingClientRect();
        return r && {left:r.left, right:r.right, top:r.top, bottom:r.bottom};
      };
      return {pane:bounds("#lab-workspace"), heading:bounds("#ai-session-title"), composer:bounds("#lab-composer"),
        mode:document.getElementById("lab-workspace")?.dataset.labState, start:bounds("#lab-start"),
        optionalProject:Boolean(document.querySelector('#project option[value="@global"]')),
        settingsClosed:!document.getElementById("lab-assistant-settings")?.matches(":popover-open")};
    });
    const {pane, heading, composer, start} = layout;
    check(label + " empty chat separates its header and docks the centered composer", layout.mode === "new" && pane && heading && composer &&
      start && heading.bottom <= composer.top + 1 &&
      Math.abs((composer.left + composer.right) / 2 - (pane.left + pane.right) / 2) <= 3 &&
      start.bottom <= pane.bottom && composer.left >= pane.left && composer.right <= pane.right, layout);
    check(label + " empty chat exposes attachments and tools with assistant settings collapsed",
      layout.optionalProject && layout.settingsClosed && await reachable("#lab-attach") && await reachable("#lab-tools"), layout);
  }

  async function checkProjectTreeAnchor() {
    const checkSidebar = () => ui.evaluate(() => {
      const tree = document.getElementById("workspace-projects");
      const tools = document.querySelector(".tools-navigation");
      const navLinks = [...document.querySelectorAll("#workspace-sidebar [data-workspace-nav] a")];
      const index = navLinks.find(link => link.dataset.section === "projects");
      return {
        top:tree.getBoundingClientRect().top,
        destinations:navLinks.map(link => link.dataset.section),
        projectTreeToggle:Boolean(tree.querySelector("#btn-toggle-my-projects")),
        duplicateIndex:Boolean(tree.querySelector("#workspace-all-projects")),
        toolsBelow:!tools || tree.getBoundingClientRect().bottom <= tools.getBoundingClientRect().top + 1,
        active:index?.getAttribute("aria-current")
      };
    });
    const home = await checkSidebar();
    await navigate("projects");
    await wait(() => ui.evaluate(() => new URL(location.href).searchParams.get("view") === "projects"), "Projects opens the project index");
    await loaded();
    await ui.visible("#view-projects");
    const index = await checkSidebar();
    await open("/tools?tab=discover");
    await ui.visible(".tools-navigation");
    const tools = await checkSidebar();
    const routes = [];
    for (const path of ["/research?view=papers", "/research?view=tasks&tab=calendar", "/lab", "/studio", "/reader"]) {
      await open(path);
      await ui.visible("[data-workspace-nav] [data-section=lab]");
      routes.push(await checkSidebar());
    }
    check("Workspace shows Home, Projects, Library and AI above a collapsible project tree",
      [home, index, tools, ...routes].every(state => Math.abs(state.top - home.top) <= 1 &&
        state.projectTreeToggle && !state.duplicateIndex && state.destinations.join(",") === "home,projects,library,lab") && tools.toolsBelow &&
      index.active === "page" && home.active === null && tools.active === null, {home,index,tools,routes});
    await navigate("home");
    await loaded();
  }

  async function reachable(selector) {
    return ui.evaluate(selector => {
      const control = document.querySelector(selector), box = control?.getBoundingClientRect();
      return Boolean(box?.width && box.height && control.contains(document.elementFromPoint(
        (box.left + box.right) / 2, (box.top + box.bottom) / 2)));
    }, selector);
  }

  async function checkReasoning() {
    const trigger = "#lab-model-trigger", picker = "#lab-model-dialog", model = "#lab-model", effort = "#lab-effort";
    const catalog = await app.request("/api/studio/models");
    const choose = async id => {
      await ui.visible(`${picker}:popover-open ${model}`);
      await wait(() => ui.evaluate(([selector,id]) => Array.from(document.querySelector(selector).options).some(option => option.value === id),
        [model,id]), "local model appears in the chooser");
      await ui.set(model,id);
    };
    const state = () => ui.evaluate(selector => {
      const input = document.querySelector(selector);
      return {type:input.type, min:Number(input.min), max:Number(input.max), value:Number(input.value),
        label:input.getAttribute("aria-valuetext"), disabled:input.disabled, drawn:input.getClientRects().length > 0,
        announces:document.getElementById("lab-effort-value")?.textContent.trim()};
    }, effort);
    const triggerReachable = await reachable(trigger);
    await ui.click(trigger);
    await choose(reasoningModel);
    const available = catalog.models.find(item => item.id === reasoningModel).efforts;
    const multiple = await state();
    const sliderReachable = await reachable(effort);
    await ui.set(effort,String(available.length - 1));
    const selected = await state();
    check("Model chooser and capability-based reasoning slider are reachable", triggerReachable && sliderReachable &&
      multiple.drawn && multiple.type === "range" && !multiple.disabled && multiple.min === 0 && multiple.max === available.length - 1 &&
      selected.value === available.length - 1 && selected.label && selected.label !== multiple.label &&
      selected.announces === selected.label, {multiple,selected,available});
    await snapshot("10h-lab-model-effort-wide");
    await choose(automaticModel);
    const automatic = await state();
    check("Changing to an automatic-only model removes adjustable reasoning levels", automatic.value === 0 &&
      automatic.max === 0 && (automatic.disabled || !automatic.drawn) && automatic.label !== selected.label, automatic);
    await choose(reasoningModel);
    const changedBack = await state();
    check("Changing back to a multi-level model re-enables its slider", changedBack.max === available.length - 1 &&
      !changedBack.disabled && changedBack.drawn && await reachable(effort), changedBack);
    await ui.click("#lab-model-close");
    await wait(() => ui.evaluate(selector => !document.querySelector(selector).matches(":popover-open"), picker), "model chooser closes");
  }

  async function checkToolsRoundTrip() {
    const draft = "Keep this unsent question when opening a research tool.";
    await ui.set("#question",draft);
    const tools = "#lab-tools-dialog", discovery = '[data-lab-tool="discovery"]', graph = '[data-lab-tool="graph"]';
    const clickTarget = await reachable("#lab-tools");
    await ui.click("#lab-tools");
    await ui.click("#lab-tools-open");
    await ui.visible(`${tools}[open] #lab-tools-directory ${discovery}`);
    const entries = await ui.evaluate(() => Array.from(document.querySelectorAll("#lab-tools-directory [data-lab-tool]"),
      row => row.dataset.labTool));
    check("Plugins opens a browsable research tools list", clickTarget && entries.includes("discovery") && entries.includes("graph") &&
      new Set(entries).size === entries.length, entries);
    await snapshot("10i-lab-tool-directory-wide");
    await ui.click(graph);
    await ui.visible("#lab-tool-page-graph");
    await snapshot("10i2-lab-tool-graph-wide");
    const backReachable = await reachable("#lab-tool-back");
    await ui.click("#lab-tool-back");
    await ui.visible(`#lab-tools-directory ${graph}`);
    check("Tool detail has a reachable in-dialog return to the list", backReachable && await ui.evaluate(selector =>
      document.activeElement === document.querySelector(selector), graph));
    await ui.click(discovery);
    await wait(() => ui.evaluate(() => location.pathname === "/tools"), "open the Research Tools page directly");
    await ui.visible("#discovery-return-lab");
    await ui.click("#discovery-return-lab");
    await wait(() => ui.evaluate(() => location.pathname === "/lab"), "return to Lab from Research Tools");
    await ui.visible(`${tools}[open] #lab-tools-directory`);
    const restored = await ui.evaluate(() => ({project:new URL(location.href).searchParams.get("project"),
      draft:document.getElementById("question").value}));
    check("Returning from Research Tools restores the project, unsent question and tool catalog", restored.project === project.id &&
      restored.draft === draft, restored);
    await ui.click(`${tools} > header [data-lab-close]`);
    await ui.set("#question", "");
  }

  async function checkSettings() {
    const from = await ui.evaluate(() => location.href);
    await navigate("settings");
    await ui.visible("#workspace-settings-nav .settings-nav");
    await ui.visible('#settings-tab-general[aria-selected="true"]');
    await ui.visible("#settings-panel-general");
    await ui.click("#settings-tab-storage");
    await ui.visible("#settings-section-storage");
    await ui.visible("#storage-data-path", dataDir);
    const settings = await ui.evaluate(() => {
      const drawn = selector => Boolean(document.querySelector(selector)?.getClientRects().length);
      return {global:drawn("#workspace-sidebar [data-workspace-nav]"), projects:drawn("#projectnav"), history:drawn("#workspace-session-sidebar"),
        folder:document.getElementById("storage-data-path")?.textContent.trim(),
        library:document.getElementById("storage-library-path")?.textContent.trim(),
        defaultPath:document.getElementById("storage-default-path")?.textContent.trim(),
        useDefault:!document.getElementById("storage-use-default")?.disabled,
        categories:Array.from(document.querySelectorAll("#workspace-settings-nav [data-settings-page]"), item => item.dataset.settingsPage),
        footer:drawn("[data-workspace-settings] [data-section='settings']"), back:drawn("#workspace-settings-back")};
    });
    const categories = ["general", "models", "ai", "storage", "extensions", "about"];
    check("Settings sidebar contains the six categories and a return action", !settings.global && !settings.projects && !settings.history &&
      !settings.footer && settings.back && settings.categories.join(",") === categories.join(","), settings);
    check("Data Location reports the isolated data and library paths and offers directory choices", settings.folder === dataDir &&
      settings.library === path.join(dataDir,"research","library") && settings.defaultPath === defaultDir &&
      settings.useDefault && await reachable("#storage-choose") && await reachable("#storage-use-default"),settings);
    await snapshot("10j-settings-storage-wide");
    await ui.click("#settings-tab-ai");
    await ui.visible("#open-prompt-workbench");
    check("AI Settings exposes one entry to the standalone prompt manager",
      !await visible("#prompt-body") && !await visible("#shell-assist"));
    await ui.click("#open-prompt-workbench");
    await ui.visible("#prompt-editor-fields:not([disabled])");
    await ui.visible("#prompt-body");
    const promptFields = await ui.evaluate(() => ["prompt-system", "prompt-body"].map(id => {
      const field = document.getElementById(id);
      const style = getComputedStyle(field);
      return {
        id, padding:style.padding, leading:parseFloat(style.lineHeight) / parseFloat(style.fontSize),
        fits:Math.abs(field.getBoundingClientRect().width - field.parentElement.clientWidth) <= 1,
      };
    }));
    check("Workspace prompt fields retain their text inset, leading and usable width", promptFields.every(field =>
      field.padding === "9px 11px" && Math.abs(field.leading - 1.75) < 0.01 && field.fits), promptFields);
    await ui.click('#view-prompts [data-prompt-settings-link="ai"]');
    await ui.visible("#open-prompt-workbench");
    await ui.click("#workspace-settings-back");
    await wait(() => ui.evaluate(href => location.href === href, from), "Settings returns to its originating screen");
    await ui.visible("#question");
    check("Settings returns to the originating project and chat", true, {from});
  }

  try {
    await resize(1440, wideHeight);
    await navigate("home");
    await loaded();
    await ui.visible("#dashboard-view");
    await snapshot("01-home-wide");
    if (!baseline) {
      const footer = await ui.evaluate(() => {
        const drawn = selector => Array.from(document.querySelectorAll(selector)).filter(node => node.getClientRects().length);
        const entries = drawn("[data-workspace-settings] :is(a,summary,button)");
        return {entries:entries.map(node => node.dataset.section || node.localName),
          inPrimaryFooter:Boolean(entries[0]?.closest("#workspace-sidebar .workspace-sidebar-footer")),
          workspace:drawn(".workspace-roots, [data-section='workspace']").length};
      });
      check("The ordinary workspace footer offers only Settings", footer.entries.length === 1 && footer.entries[0] === "settings" &&
        footer.inPrimaryFooter && footer.workspace === 0, footer);
      await checkDashboard("Wide Home", ["today","active_projects","ai_review"], true);
      const variants = await ui.evaluate(() => {
        const style = variant => getComputedStyle(document.querySelector(`.dashboard-widget > .card--${variant}`));
        const primary = style("primary"), secondary = style("secondary"), compact = style("compact"), empty = style("empty");
        return {
          primaryBorder: primary.borderTopColor, secondaryBorder: secondary.borderTopColor,
          primaryShadow: primary.boxShadow, surface: secondary.backgroundColor,
          inset: compact.backgroundColor, emptyBackground: empty.backgroundColor, emptyBorder: empty.borderTopStyle,
          compactPadding: parseFloat(compact.paddingTop), normalPadding: parseFloat(secondary.paddingTop)
        };
      });
      check("Home cards show primary emphasis, inset compact cards and dashed empty states",
        variants.primaryBorder !== variants.secondaryBorder && variants.primaryShadow !== "none" &&
        variants.inset !== variants.surface && variants.emptyBackground === variants.inset &&
        variants.emptyBorder === "dashed" && variants.compactPadding < variants.normalPadding, variants);
      await checkDashboardPreferences();
      await checkProjectTreeAnchor();
    }
    const calendar = '#dashboard-view .dashboard-calendar-links a[href*="view=tasks"]';
    await ui.visible(calendar);
    await ui.evaluate(selector => document.querySelector(selector).scrollIntoView({block:"center"}), calendar);
    await snapshot("01b-home-calendar-action-wide");
    await ui.click(calendar);
    await wait(() => ui.evaluate(() => new URL(location.href).searchParams.get("view") === "tasks"), "Home’s task action opens Tasks");
    await loaded();
    const taskView = await ui.evaluate(name => ({url:location.pathname + location.search,
      calendar:Boolean(document.querySelector(".calendar-head")), hasTask:document.querySelector("#main").innerText.includes(name)}), taskName);
    check("Home opens the task calendar directly", taskView.calendar && taskView.hasTask, taskView);
    await snapshot("02-task-calendar-wide");

    await navigate("library");
    await ui.visible(".library-paper-title", title);
    const importAction = '[data-action="new-paper"].primary';
    const rail = "#context-rail";
    const libraryLayout = {importVisible:await visible(importAction), inspectorVisible:await visible(rail),
      reservedWidth:await ui.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".workspace-region")).marginRight))};
    check("Library has visible primary Import and no default empty inspector", libraryLayout.importVisible &&
      !libraryLayout.inspectorVisible && libraryLayout.reservedWidth === 0, libraryLayout);
    await snapshot("03-library-default-wide");
    await ui.click(importAction);
    await ui.visible("#modal[open]");
    check("Visible Import opens its own dialog", await ui.evaluate(() => /导入|import/i.test(document.querySelector("#dialog-title").textContent)));
    await snapshot("04-library-import-wide");
    await ui.click("#modal-close");
    const libraryWidth = await ui.evaluate(() => document.querySelector(".workspace-region").getBoundingClientRect().width);
    await ui.click('[data-library-selection="' + paper.id + '"]');
    const selectionLayout = await ui.evaluate(() => ({mode:document.body.dataset.railMode,
      width:document.querySelector(".workspace-region").getBoundingClientRect().width,
      selected:document.querySelector("[data-library-selection]:checked")?.dataset.librarySelection}));
    check("Selecting a paper preserves the Library layout", selectionLayout.mode === "hidden" &&
      selectionLayout.width === libraryWidth && selectionLayout.selected === paper.id, selectionLayout);
    const paperDetails = '[data-inspect-object="paper"][data-id="' + paper.id + '"]';
    check("Paper details have a visible row action", await visible(paperDetails));
    await ui.click(paperDetails);
    await wait(() => visible(rail), "explicit paper details open the inspector");
    await ui.visible("#rail-context", title);
    check("Explicit paper details show the selected object", await visible(rail));
    await snapshot("05-library-paper-detail-wide");
    await ui.click("#rail-close");
    const closedDetails = await ui.evaluate(selector => ({mode:document.body.dataset.railMode,
      focused:document.activeElement === document.querySelector(selector),
      width:document.querySelector(".workspace-region").getBoundingClientRect().width}), paperDetails);
    check("Closing paper details restores focus and content width", closedDetails.mode === "hidden" &&
      closedDetails.focused && closedDetails.width === libraryWidth, closedDetails);

    await ui.set("#paper-query", "Solar caure");
    const edit = await ui.evaluate(() => {
      const query = document.querySelector("#paper-query");
      query.focus();
      query.setSelectionRange(8, 8);
      const inserted = document.execCommand("insertText", false, "pt");
      const active = document.querySelector("#paper-query");
      return {inserted,value:active.value,start:active.selectionStart,end:active.selectionEnd,
        focused:document.activeElement === active};
    });
    check("Mid-query typing keeps the Library insertion point", edit.inserted && edit.focused &&
      edit.value === "Solar capture" && edit.start === 10 && edit.end === 10, edit);
    const replace = await ui.evaluate(() => {
      const query = document.querySelector("#paper-query");
      query.focus();
      query.setSelectionRange(6, 10);
      const inserted = document.execCommand("insertText", false, "cap");
      const active = document.querySelector("#paper-query");
      return {inserted,value:active.value,start:active.selectionStart,end:active.selectionEnd,
        focused:document.activeElement === active};
    });
    check("Replacing selected query text keeps focus and the expected insertion point", replace.inserted && replace.focused &&
      replace.value === "Solar capure" && replace.start === 9 && replace.end === 9, replace);

    await open("/research?project=" + project.id);
    await loaded();
    await ui.visible("#project-modules");
    const tree = "#projectnav";
    const navigation = await ui.evaluate(project => ({
      shared:document.querySelectorAll("#workspace-sidebar [data-workspace-nav]").length === 1,
      modules:document.querySelector("#project-modules")?.parentElement.querySelector("[data-project]")?.dataset.project,
      current:document.querySelector('#project-modules [data-tab-key="overview"]')?.getAttribute("aria-current"),
      nested:Boolean(document.querySelector("#workspace-context #project-modules")),
      headerModules:Boolean(document.querySelector(".workspace-bar #project-modules, #workarea #project-modules")),
      oldInspector:Boolean(document.querySelector("#shell-inspect")),project
    }), project.id);
    check("Project modules form secondary navigation in the shared sidebar", await visible(tree) &&
      navigation.shared && navigation.nested && navigation.modules === project.id && navigation.current === "page" &&
      !navigation.headerModules && !navigation.oldInspector, navigation);
    await snapshot("06-project-wide");
    if (!baseline) await checkDashboard("Wide project Overview", ["project_status","research_questions","project_brief"]);
    await resize(900, 620);
    await snapshot("07-project-compact-closed");
    if (!baseline) await checkDashboard("Compact project Overview", ["project_status","research_questions"]);
    const compactWidth = await ui.evaluate(() => document.querySelector("#workarea").getBoundingClientRect().width);
    await ui.click("#workspace-nav-toggle");
    const otherLink = '#projectnav [data-project="' + other.id + '"]';
    await ui.evaluate(selector => document.querySelector(selector).scrollIntoView({block:"nearest"}), otherLink);
    const opens = await wait(() => visible(otherLink), "compact switcher exposes the other project", 2200)
      .catch(() => false);
    const compactNavigation = await ui.evaluate(() => ({
      expanded:document.querySelector("#workspace-nav-toggle").getAttribute("aria-expanded"),
      width:document.querySelector("#workarea").getBoundingClientRect().width,
      overlay:document.body.classList.contains("workspace-nav-open")
    }));
    check("Compact project navigator opens over the workbench", opens && compactNavigation.overlay &&
      compactNavigation.expanded === "true" && compactNavigation.width === compactWidth, compactNavigation);
    await snapshot("08-project-compact-open");
    if (opens) {
      await ui.click(otherLink);
      await wait(() => ui.evaluate(id => new URL(location.href).searchParams.get("project") === id, other.id), "switch projects");
      await loaded();
      check("Choosing a compact project dismisses its navigator", !await visible(tree));
      await snapshot("09-project-compact-after-switch");
      await ui.click("#workspace-nav-toggle");
      await wait(() => visible(tree), "reopen compact navigator");
      if (baseline && await visible(".workspace-roots summary")) {
        await ui.click(".workspace-roots summary");
        await ui.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true,cancelable:true})));
        check("Escape closes the workspace menu before its compact navigator", await visible("#workspace-sidebar") &&
          await ui.evaluate(() => !document.querySelector(".workspace-roots").open &&
            document.activeElement === document.querySelector(".workspace-roots summary")));
      }
      await ui.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true,cancelable:true})));
      check("Escape dismisses the compact navigator and restores focus", !await visible(tree) &&
        await ui.evaluate(() => document.activeElement?.id === "workspace-nav-toggle"));
    }
    if (!baseline) {
      await navigate("home");
      await loaded();
      await ui.visible("#dashboard-view");
      await checkDashboard("Compact Home", ["today","active_projects"], true);
      await snapshot("09b-home-compact");
    }
    await navigate("library");
    await ui.visible(".library-paper-title", title);
    check("Compact global navigation opens the unscoped Library and closes", !await visible("#workspace-sidebar") &&
      await ui.evaluate(() => !new URL(location.href).searchParams.has("project")));
    check("Import remains visible in compact Library", await visible(importAction));
    await snapshot("10-library-compact");

    const meeting = await app.request("/api/studio/sessions", "POST", {
      topic:"Compare the solar interpolation with the published model", projectId:project.id,
      members: baseline ? [{model:reasoningModel}] : [{model:reasoningModel}, {model:automaticModel}],
      preset:"work", start_agenda_draft:!baseline
    }, 201);
    if (!baseline) {
      await wait(async () => (await app.request("/api/studio/sessions/" + meeting.id)).board?.state === "published",
        "published two-seat Roundtable fixture");
    }
    await open("/studio?session=" + meeting.id);
    await ui.visible("#meeting-actions-toggle");
    if (!baseline) {
      await ui.visible("#room-chat-toggle");
      await checkAIShell("roundtable", true, "#studio-session-sidebar");
      check("Compact Roundtable keeps the global assistant and context rail hidden",
        !await visible("#shell-assist") && !await visible(rail));
      await open("/research?project=" + project.id);
      await loaded();
    }
    await ui.click("#shell-assist");
    await ui.visible("#rail-prompt");
    // The WK click helper bypasses hit testing. Check that the session toolbar
    // or workspace behind the overlay cannot intercept its close control.
    const closeTarget = await ui.evaluate(() => {
      const close = document.getElementById("rail-close");
      const {x,y,width,height} = close.getBoundingClientRect();
      const target = document.elementFromPoint(x + width/2, y + height/2);
      return {reachable:close.contains(target), hit:target?.closest("button")?.id || target?.localName};
    });
    check("Compact AI overlay close control is reachable by pointer", closeTarget.reachable, closeTarget);
    await snapshot(baseline ? "10b-roundtable-ai-overlay-compact" : "10b-research-ai-overlay-compact");
    await ui.click("#rail-close");
    await wait(() => ui.evaluate(() => document.getElementById("context-rail").hidden), "AI overlay closes");
    check("Closing the AI overlay restores focus", await ui.evaluate(() => document.activeElement?.id === "shell-assist"));

    if (!baseline) {
      const chat = "/lab?project=" + project.id;
      await open(chat);
      await ui.visible("#question");
      check("Chat keeps the global assistant and context rail hidden",
        !await visible("#shell-assist") && !await visible(rail));
      await checkAIShell("single", true, "#lab-history");
      await checkNewChat("900px");
      await snapshot("10c-lab-empty-compact");
      await resize(760, 620);
      await checkAIShell("single", true, "#lab-history");
      await checkNewChat("760px");
      await resize(1440, wideHeight);
      await open("/studio?session=" + meeting.id);
      await ui.visible("#meeting-actions-toggle");
      await ui.visible("#room-chat-toggle");
      await checkAIShell("roundtable", false, "#studio-session-sidebar");
      await checkStudioResources("Direct meeting", ["modules/studio/entry.js", "modules/studio/composer.js", "studio-room.css", "modules/studio/meeting-board.js"],
        ["studio-setup.css", "modules/studio/seating-plan.js", "studio-diff.css", "modules/shared/plugin-market.js"]);
      if (!await visible("#run-note")) await ui.click("#room-chat-toggle");
      await ui.click("#run-plugins");
      const pluginMenu = await ui.evaluate(() => document.getElementById("run-plugins").getAttribute("aria-controls"));
      await ui.click(`#${pluginMenu} [role="menuitem"]`);
      await ui.visible("#plugin-tools-dialog[open]");
      await checkStudioResources("Meeting tools", ["modules/shared/plugin-market.js", "plugin-market.css"], ["studio-diff.css"]);
      await ui.click("#plugin-tools-close");
      await snapshot("10e-roundtable-two-nav-wide");
      if (!await visible("#room-tab-chat")) await ui.click("#room-chat-toggle");
      const draft = "Keep this question in the meeting.";
      await ui.set("#run-note", draft);
      await ui.click("#studio-room-controls > summary");
      await ui.click("#room-tab-opinions");
      await ui.visible("#meeting-opinions");
      await ui.click("#agenda-toggle");
      const agendaTitle = "Verify the cited source";
      await ui.click("#meeting-agenda .ag-title", agendaTitle);
      await ui.visible('#room-tab-chat[aria-selected="true"]');
      const selectedDraft = await ui.visible("#run-note");
      check("An agenda item opens Conversation and focuses the preserved draft",
        selectedDraft.value === draft + "\n" + agendaTitle &&
        await ui.evaluate(() => document.activeElement === document.getElementById("run-note")));
      // Feed the production meeting update handler a recorded legacy change, which
      // read-only model rounds can no longer produce. The normal review control opens it.
      const recorded = await app.request("/api/studio/sessions/" + meeting.id);
      await ui.evaluate(session => {
        session.rounds = [{number:1, created_at:session.created_at, turns:[{seat:session.members[0].id,
          status:"done", finished_at:session.created_at, text:"Fixture revision",
          changes:[{path:"fixture.md", before:"Original", after:"Revised", diff:"-Original\n+Revised"}]}]}];
        window.dispatchEvent(new CustomEvent("meeting-agenda-updated", {detail:{session}}));
        const toggle = document.getElementById("files-toggle");
        if (toggle.hidden) throw Error("The stored change did not expose document review");
        toggle.click();
      }, recorded);
      await ui.visible("#files-view");
      await checkStudioResources("Document review", ["studio-diff.css"], []);
      // Use the Conversations "+" route so resource timing starts in a fresh setup document.
      await open("/studio?" + new URLSearchParams({project: project.id, new: "1"}));
      await ui.visible("#new-topic");
      const setupFits = await ui.evaluate(() => {
        const setup = document.getElementById("setup-scroll");
        return setup.scrollHeight <= setup.clientHeight + 1;
      });
      check("Wide Roundtable fits its initial setup on one screen", wideHeight < 900 || setupFits);
      await ui.click("#studio-setup-controls > summary");
      assert.equal((await ui.visible("#create-project")).value, project.id, "new Roundtable keeps the project scope");
      const roundtable = await ui.evaluate(() => {
        const container = document.getElementById("setup-scroll");
        const pane = container.getBoundingClientRect();
        const topicRow = (container.querySelector(".studio-topic-grid") || document.getElementById("create-composer")).getBoundingClientRect();
        return {paneCenter:pane.left + container.clientLeft + container.clientWidth / 2, topicRowCenter:(topicRow.left + topicRow.right) / 2,
          optionalProject:Array.from(document.getElementById("create-project").options).some(option => option.value === "@global")};
      });
      check("Roundtable setup centers its topic row and exposes optional project and topic tools controls",
        roundtable.optionalProject && Math.abs(roundtable.paneCenter - roundtable.topicRowCenter) <= 3 &&
        await reachable("#create-commands"), roundtable);
      await snapshot("10f-roundtable-new-wide");
      await checkStudioResources("New meeting",
        ["modules/studio/entry.js", "modules/studio/composer.js", "studio-setup.css", "modules/studio/studio-setup.js", "modules/studio/seating-plan.js"],
        ["studio-diff.css", "studio-room.css", "modules/studio/meeting-board.js", "modules/shared/plugin-market.js", "modules/studio/cli-edit-review.js"]);
      await ui.set("#new-topic", "Synthetic Studio resource transition");
      await ui.click("#member-picker");
      await ui.click("#member-options .model-option input:not(:checked)");
      await ui.visible("#chosen-members .chosen-member");
      await ui.click("#member-picker");
      await ui.click(".studio-seating-diagram > summary");
      await ui.visible("#seating-room .seated-person");
      // WebKit can round repeated timeOrigin reads differently within the same page.
      await ui.evaluate(() => { window.__setupDocument = document; return true; });
      await ui.click("#create-submit");
      await ui.visible("#chat-header");
      assert.equal(await ui.evaluate(() => {
        const same = window.__setupDocument === document;
        delete window.__setupDocument;
        return same;
      }), true, "creating a meeting keeps the live document");
      await checkStudioResources("Created meeting", ["studio-room.css", "modules/studio/meeting-board.js", "modules/studio/cli-edit-review.js"],
        ["studio-diff.css", "modules/shared/plugin-market.js"]);
      await open(chat);
      await ui.visible("#question");
      await checkAIShell("single", false, "#lab-history");
      await checkNewChat("Wide");
      await snapshot("10g-lab-empty-wide");
      await checkReasoning();
      await checkToolsRoundTrip();
      await checkSettings();
      assert.deepEqual(gateway.errors, []);
      const modelCalls = gateway.calls.map(call => call.kind);
      check("Navigation, tool browsing and model selection submit no conversation messages", !modelCalls.includes("statement"), modelCalls);
    }

    async function appearance(mode, size, color) {
      await navigate("settings");
      await ui.visible("#settings-panel-general");
      await ui.visible("#setting-appearance:enabled");
      await ui.set("#setting-appearance", mode);
      await ui.set("#setting-text-size", size);
      await ui.set("#setting-color-theme", color);
      await wait(async () => {
        const stored = await app.request("/api/studio/settings");
        return stored.appearance === mode && stored.text_size === size && stored.color_theme === color &&
          await ui.evaluate(() => /^(Saved|已保存)$/.test(document.getElementById("appearance-status").textContent.trim()));
      }, "appearance stored and confirmed");
      if (baseline) await navigate("lab");
      else await ui.click("#workspace-settings-back");
      await ui.visible("#question");
      await wait(() => ui.evaluate(() => !document.getElementById("lab-start").disabled), "Lab composer ready");
    }
    const lab = () => ui.evaluate(() => {
      const root = document.documentElement;
      const computed = id => getComputedStyle(document.querySelector(id));
      return {theme:root.dataset.theme,size:root.dataset.textSize,colorTheme:root.dataset.colorTheme,
        rootBackground:getComputedStyle(root).backgroundColor, cardBackground:computed(".lab-composer").backgroundColor,
        questionSize:parseFloat(computed("#question").fontSize), buttonColor:computed("#lab-start").backgroundColor};
    });
    await resize(1440, wideHeight);
    await appearance("light", "standard", "iris");
    const standard = await lab();
    await snapshot("11-lab-light-wide");
    await appearance("dark", "extra-large", "blue");
    const manual = await lab();
    check("AI Lab renders the selected dark, XL and blue appearance", manual.theme === "dark" &&
      manual.size === "extra-large" && manual.colorTheme === "blue" && manual.questionSize > standard.questionSize &&
      manual.cardBackground !== standard.cardBackground && manual.buttonColor !== standard.buttonColor, {standard,manual});
    await snapshot("12-lab-dark-xl-blue-wide");
    await resize(900, 620);
    await snapshot("13-lab-dark-xl-blue-compact");
    if (!baseline) {
      await open("/dev/ui-kit");
      await wait(() => ui.evaluate(() => location.pathname === "/dev/ui-kit" &&
        document.readyState === "complete" && Boolean(document.querySelector("#ui-kit-menu-trigger"))),
      "Living UI Kit loads in WKWebView");
      const menu = await ui.evaluate(() => {
        const trigger = document.querySelector("#ui-kit-menu-trigger");
        const popup = document.querySelector("#ui-kit-sample-menu");
        const items = [...popup.querySelectorAll('[role="menuitem"]')];
        const tabPaths = [false, true].map(shiftKey => {
          trigger.click();
          const openedAtFirst = document.activeElement === items[0] && !popup.hidden;
          const event = new KeyboardEvent("keydown", {
            key:"Tab", shiftKey, bubbles:true, cancelable:true
          });
          document.activeElement.dispatchEvent(event);
          return {openedAtFirst, closed:popup.hidden, keepsDefault:!event.defaultPrevented,
            focusAnchor:document.activeElement === trigger, expanded:trigger.getAttribute("aria-expanded")};
        });
        trigger.click();
        const outside = document.querySelector("#ui-kit-theme");
        outside.focus();
        return {itemsOutOfTabOrder:items.length > 0 && items.every(item => item.tabIndex === -1),
          tabPaths, outsideCloses:popup.hidden && document.activeElement === outside};
      });
      check("Living UI Kit menu releases keyboard focus without trapping Tab", menu.itemsOutOfTabOrder &&
        menu.tabPaths.every(result => result.openedAtFirst && result.closed && result.keepsDefault &&
          result.focusAnchor && result.expanded === "false") && menu.outsideCloses, menu);
    }
  } finally {
    await writeFile(path.join(output,"checks.json"), JSON.stringify(report,null,2) + "\n");
  }
  if (!baseline) assert.ok(report.every(entry => entry.passed !== false), "See the acceptance gaps in checks.json");
}

async function main() {
  assert.equal(process.platform, "darwin");
  const [bundle, destination, mode] = process.argv.slice(2);
  assert.ok(bundle && destination && [undefined, "baseline", "--short-display"].includes(mode),
    "Pass a signed app bundle, an evidence directory and optionally baseline or --short-display");
  const options = {baseline:mode === "baseline", wideHeight:mode === "--short-display" ? 620 : 900};
  const output = path.resolve(destination);
  await mkdir(output, {recursive:true});
  const base = await realpath(await mkdtemp(path.join(tmpdir(), "sci-workbench-ui-")));
  try {
    const session = await fixture(await realpath(bundle), base);
    try { await run(session, output, options); }
    finally {
      try { await session.app.close(); }
      finally { await closeServer(session.gateway.server); }
    }
  } finally {
    await rm(base, {recursive:true,force:true});
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
