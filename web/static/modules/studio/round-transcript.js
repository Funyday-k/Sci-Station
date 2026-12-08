import { SciMarkdown } from "../shared/scientific-markdown.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { buildHostMessageArticle, buildTurnMessageArticle, setTurnChildrenButtonContent } from "./dom.js";
import { decodeReference, paperHref } from "./science-meeting.js";
import { detailText } from "./state.js";
import { discussionPresets, roundDiscussion } from "./discussion-presets.js";

export function createRoundTranscript(deps, openChildren, allChanges) {
  const { $, state, identity } = deps;

  function renderMessageBody(article, source, cache) {
    SciMarkdown.render(article.querySelector(".message-body"), source, { headingShift: 3, cache });
    article.querySelector(".message-header").append(SciMarkdown.copyButton(source));
  }

  function hostMessage(text, at, target = "", round = 0, automatic = false) {
    const recipient = target && (round ? identity.sourceIdentity(target, state.session, round).label : identity.seatName(target));
    const label = automatic ? "持续推进 · 下一轮任务" : recipient ? `→ ${recipient}` : "";
    const article = buildHostMessageArticle({ label, at, automatic });
    if (round) article.id = `round-${round}-host`;
    renderMessageBody(article, text, true);
    for (const item of state.session?.materials || []) {
      if ((item.added_round || 0) !== round) continue;
      const source = decodeReference(item.excerpt);
      if (!source || !source.projectId || source.projectId !== state.session.project_id) continue;
      const cite = document.createElement("div");
      cite.className = "ai-source provenance-rail";
      const link = document.createElement("a");
      link.href = paperHref(source);
      link.className = "provenance-link";
      const page = SciStationI18n.text(`第 ${source.page} 页`, `p. ${source.page}`);
      link.textContent = [source.title, page].filter(Boolean).join(" · ");
      cite.append(link);
      article.querySelector(".message-content").append(cite);
    }
    return article;
  }

  function renderRounds() {
    const session = state.session;
    const rounds = session?.rounds || [];
    $("no-rounds").hidden = rounds.length > 0 || session?.agenda_draft_status === "drafting";
    const singleSeatSubagent = !session?.lab_thread && (state.settings?.max_children ?? 1) >= 1 && identity.sessionMembers(session).length === 1;
    $("no-rounds").textContent = singleSeatSubagent
      ? SciStationI18n.text(
        "点击“开始”启动圆桌；仅 1 位成员时将要求其调用至少 1 个子代理参与讨论。",
        "Click Start to begin; a single-model roundtable requires calling at least one sub-agent.",
      )
      : SciStationI18n.text("点击“开始”，让参与者回应。", "Click Start to invite participants to respond.");
    const key = JSON.stringify([
      session?.topic, session?.members, session?.materials, rounds, session?.events, session?.status === "running",
    ]);
    if (state.roundsKey === key) return;
    const firstRender = state.roundsKey === "";
    state.roundsKey = key;
    const scroll = $("table-scroll");
    const previousTop = scroll.scrollTop;
    const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 110;
    const openDetails = new Set(
      [...$("rounds").querySelectorAll("details[open]")].map((node) => node.dataset.key),
    );
    $("rounds").replaceChildren();
    if (session?.topic) $("rounds").append(hostMessage(session.topic, session.created_at));
    let currentRound = 0;
    const eventRounds = new Map();
    for (const event of session?.events || []) {
      if (event.type === "round_started") currentRound = event.round || currentRound + 1;
      eventRounds.set(event, event.round || currentRound);
    }
    let latestUseful = null;
    for (const round of rounds) {
      const section = document.createElement("section");
      section.className = "round";
      section.id = `round-${round.number}`;
      const title = document.createElement("h2");
      title.className = "sr-only";
      title.textContent = SciStationI18n.text(`第 ${round.number} 轮`, `Round ${round.number}`);
      section.append(title);
      const actual = roundDiscussion(round);
      const context = document.createElement("details");
      context.className = "round-discussion-context";
      context.dataset.key = "round-info-" + round.number;
      context.open = openDetails.has(context.dataset.key);
      const roundLabel = document.createElement("summary");
      roundLabel.textContent = title.textContent;
      const roundMode = document.createElement("span");
      roundMode.textContent = `${discussionPresets[actual.preset].label}${actual.preset !== "work" ? ` · ${discussionPresets[actual.preset].phases[actual.phase]}` : ""} · 只读`;
      context.append(roundLabel, roundMode);
      if (round.project_rules?.length) {
        const details = document.createElement("details");
        details.className = "round-project-rules";
        details.dataset.key = `${round.number}-project-rules`;
        details.open = openDetails.has(details.dataset.key);
        const summary = document.createElement("summary");
        summary.textContent = `项目规则 · ${round.project_rules.length} 条`;
        const versions = document.createElement("ul");
        for (const rule of round.project_rules) {
          const entry = document.createElement("li");
          const digest = document.createElement("code");
          digest.textContent = rule.digest;
          entry.append(`${rule.path} · `, digest);
          versions.append(entry);
        }
        details.append(summary, versions);
        context.append(details);
      }
      if (round.plugin_guidance?.length) {
        const details = document.createElement("details");
        details.className = "round-project-rules round-plugin-guidance";
        details.dataset.key = round.number + "-plugin-guidance";
        details.open = openDetails.has(details.dataset.key);
        const summary = document.createElement("summary");
        summary.textContent = "本轮插件 · " + round.plugin_guidance.length + " 个";
        const items = document.createElement("ul");
        for (const plugin of round.plugin_guidance) {
          const entry = document.createElement("li");
          const name = document.createElement("strong");
          name.textContent = (plugin.name || plugin.id) + " · " + plugin.version;
          const guidance = document.createElement("p");
          guidance.textContent = plugin.round_guidance;
          entry.append(name, guidance);
          items.append(entry);
        }
        details.append(summary, items);
        context.append(details);
      }
      section.append(context);
      if (round.note || session.materials?.some((item) => item.added_round === round.number && decodeReference(item.excerpt))) {
        section.append(hostMessage(round.note || "", round.created_at, round.target, round.number, round.auto === true));
      }
      const turns = (round.turns || [])
        .map((turn, index) => ({ turn, index }))
        .sort((a, b) => {
          const first = Date.parse(a.turn.started_at);
          const second = Date.parse(b.turn.started_at);
          return Number.isFinite(first) && Number.isFinite(second) ? first - second : a.index - b.index;
        });
      for (const { turn } of turns) {
        const speaker = identity.turnIdentity(turn, session, round);
        const showModel = speaker.model && speaker.model !== speaker.label;
        const progress = turn.status === "running" ? "正在工作…" : turn.status === "error" ? "未完成" : "";
        const article = buildTurnMessageArticle({ speaker, showModel, turn, progress, roundLabel: roundLabel.textContent });
        article.className = "message agent-message ai-message";
        article.id = `round-${round.number}-${turn.seat}`;
        article.dataset.speakerModel = speaker.model;
        article.dataset.speakerEffort = speaker.effort;
        if (turn.text) renderMessageBody(article, turn.text, turn.status !== "running");
        const events = (session.events || []).filter(
          (event) =>
            event.seat === turn.seat &&
            eventRounds.get(event) === round.number &&
            !["seat_started", "seat_done"].includes(event.type) &&
            !event.type.startsWith("child_") &&
            !event.type.startsWith("report_"),
        );
        const children = turn.children || [];
        const changes = turn.changes || [];
        if (children.length) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "button ghost small child-entry";
          setTurnChildrenButtonContent(button, children.length);
          button.id = `children-open-${turn.seat}-${round.number}`;
          const childSummary = deps.getRoom()?.children.summary(children);
          button.setAttribute("aria-controls", "children-panel");
          button.setAttribute("aria-haspopup", "dialog");
          button.setAttribute("aria-expanded", "false");
          if (childSummary) button.dataset.childEntryState = childSummary.state;
          button.title = childSummary?.label || SciStationI18n.text("查看本轮子代理", "View child agents for this turn");
          button.addEventListener("click", () => openChildren({ seat: turn.seat, round: round.number, opener: button }));
          article.querySelector(".message-content").append(button);
        }
        if (changes.length || events.length || turn.error) {
          const details = document.createElement("details");
          details.className = "disclosure disclosure--quiet message-work";
          details.dataset.key = `${round.number}-${turn.seat}-work`;
          details.open = openDetails.has(details.dataset.key);
          const summary = document.createElement("summary");
          summary.textContent = [
            changes.length ? SciStationI18n.text(`${changes.length} 次修改`, `${changes.length} file edits`) : "",
            events.length ? SciStationI18n.text(`工具记录 · ${events.length}`, `Tool timeline · ${events.length}`) : "",
            turn.error ? SciStationI18n.text("查看错误", "View error") : "",
          ].filter(Boolean).join(" · ");
          details.append(summary);
          const inner = document.createElement("div");
          inner.className = "message-work-inner";
          if (turn.error) {
            const error = document.createElement("div");
            error.className = "turn-error";
            error.textContent = detailText(turn.error);
            inner.append(error);
          }
          if (events.length) {
            const heading = document.createElement("h4");
            heading.textContent = SciStationI18n.text("工具记录", "Tool events");
            inner.append(heading);
            for (const event of events) {
              const line = document.createElement("div");
              line.className = "tool-event";
              line.textContent = identity.activityEvent(event).text;
              inner.append(line);
            }
          }
          if (changes.length) {
            const heading = document.createElement("h4");
            heading.textContent = SciStationI18n.text("文件改动", "File edits");
            inner.append(heading);
            for (const [changeIndex, change] of changes.entries()) {
              const button = document.createElement("button");
              button.type = "button";
              button.className = "button ghost small turn-change";
              button.textContent = `${change.path} ↗`;
              button.addEventListener("click", () => {
                deps.openChanges(
                  {
                    ...change,
                    round: round.number,
                    seat: turn.seat,
                    revision: `${round.number}:${turn.seat}:${changeIndex}`,
                  },
                  button,
                );
              });
              inner.append(button);
            }
          }
          details.append(inner);
          article.querySelector(".message-content").append(details);
        }
        section.append(article);
        if (turn.text) latestUseful = article;
      }
      const checkpoint = round.checkpoint;
      if (checkpoint?.items?.length) {
        const details = document.createElement("details");
        details.className = "round-checkpoint";
        details.dataset.key = `${round.number}-checkpoint`;
        details.open = openDetails.has(details.dataset.key);
        const summary = document.createElement("summary");
        const through = Number(checkpoint.through_round) || round.number;
        summary.textContent = `阶段摘要 · 截至第 ${through} 轮`;
        const list = document.createElement("ul");
        for (const item of checkpoint.items) {
          const row = document.createElement("li");
          row.append(document.createTextNode(item.text || ""));
          if (item.round && item.seat) {
            const source = document.createElement("button");
            source.type = "button";
            source.className = "button ghost small continuous-source";
            source.textContent = `第 ${item.round} 轮 · ${identity.sourceIdentity(item.seat, session, item.round, item).label}`;
            source.addEventListener("click", () => {
              const navigated = deps.getRoom()?.reportUI.jump(Number(item.round), item.seat, item.model);
              if (!navigated) {
                const target = document.getElementById(`round-${item.round}-${item.seat}`);
                target?.scrollIntoView({ behavior: "smooth", block: "center" });
                target?.focus({ preventScroll: true });
              }
            });
            row.append(document.createTextNode(" "), source);
          }
          list.append(row);
        }
        details.append(summary, list);
        section.append(details);
      }
      $("rounds").append(section);
    }
    deps.getRoom()?.reportUI.linkStatements($("rounds"), session);
    if (state.anchor) {
      state.anchor = "";
      requestAnimationFrame(deps.scrollAnchor);
    } else if (firstRender || nearBottom) {
      requestAnimationFrame(() => {
        if (firstRender && latestUseful) deps.scrollToMessage(latestUseful, "end");
        else scroll.scrollTop = scroll.scrollHeight;
        $("latest-message").hidden = true;
      });
    } else {
      requestAnimationFrame(() => {
        scroll.scrollTop = previousTop;
        $("latest-message").hidden = false;
      });
    }
    const changes = allChanges();
    const count = new Set(changes.map((change) => change.path)).size;
    $("files-toggle").hidden = !count;
    $("change-count").hidden = !count;
    $("change-count").textContent = count;
    const reviewLabel = `查看 ${count} 个文件的改动`;
    $("files-toggle").setAttribute("aria-label", reviewLabel);
    $("files-toggle").title = reviewLabel;
    if (!count) deps.closeChanges(false);
    deps.renderChanges();
  }

  return { renderMessageBody, hostMessage, renderRounds };
}
