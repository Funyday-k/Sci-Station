import {control, text, element, label, button, selectOptions, feedback, providerID} from "./provider-profile-data.js";

export function initializeProviderRoutes(save) {
  let routes = [];
  let models = [];
  let disabled = true;

  function available(route) {
    return models.find(([id]) => !route.members.includes(id));
  }

  function redraw(getFocus) {
    control("route-list").replaceChildren(...routes.map(route => {
      const group = element("div", "provider-stack provider-route");
      const id = element("input");
      id.value = route.id;
      id.spellcheck = false;
      id.maxLength = 128;
      id.oninput = () => { route.id = id.value; };
      group.append(label(id, text("路由 ID", "Route ID")));
      const members = element("ol", "provider-stack provider-route-members");
      for (const [index, member] of route.members.entries()) {
        const row = element("li", "provider-route-member");
        const picker = element("select");
        selectOptions(picker, models.filter(([id]) => id === member || !route.members.includes(id)), member);
        picker.setAttribute("aria-label", index === 0 ? text("首选模型", "Primary model")
          : text(`回退模型 ${index}`, `Fallback model ${index}`));
        picker.onchange = () => {
          route.members[index] = picker.value;
          redraw(() => control("route-list").children[routes.indexOf(route)].querySelectorAll("select")[index]);
        };
        row.append(picker);
        const move = button(text("上移", "Move up"), () => {
          const previous = route.members[index - 1];
          route.members[index - 1] = member;
          route.members[index] = previous;
          redraw(() => control("route-list").children[routes.indexOf(route)].querySelectorAll("select")[index - 1]);
        });
        move.disabled = index === 0;
        move.setAttribute("aria-label", text("向上移动", "Move up ") + picker.getAttribute("aria-label"));
        const remove = button(text("移除", "Remove"), () => {
          route.members.splice(index, 1);
          redraw(() => control("route-list").children[routes.indexOf(route)].querySelector("select, button"));
        }, "ghost");
        remove.setAttribute("aria-label", text("移除", "Remove ") + picker.getAttribute("aria-label"));
        row.append(move, remove);
        members.append(row);
      }
      const actions = element("div", "provider-actions");
      const add = button(route.members.length ? text("添加回退模型", "Add fallback") : text("添加模型", "Add model"), () => {
        const next = available(route);
        if (!next) return;
        route.members.push(next[0]);
        redraw(() => control("route-list").children[routes.indexOf(route)].querySelectorAll("select")[route.members.length - 1]);
      });
      add.disabled = !available(route);
      const remove = button(text("移除路由", "Remove route"), () => {
        const index = routes.indexOf(route);
        routes.splice(index, 1);
        redraw(() => control("route-list").children[index]?.querySelector("input") || control("routes-save"));
      }, "ghost");
      remove.setAttribute("aria-label", text("移除路由 ", "Remove route ") + route.id);
      actions.append(add, remove);
      group.append(members, actions);
      return group;
    }));
    control("routes-add").disabled = disabled || !models.length;
    getFocus?.()?.focus();
  }

  control("routes-add").onclick = () => {
    if (!models.length) return;
    routes.push({id: providerID("route"), members: [models[0][0]]});
    redraw(() => control("route-list").lastElementChild.querySelector("input"));
  };
  control("routes-save").onclick = () => {
    const ids = routes.map(route => route.id.trim());
    const modelIDs = models.map(([id]) => id);
    if (new Set(ids).size !== routes.length || ids.some(id => !/^[\w./:@-]{1,128}$/.test(id) ||
        id.startsWith("external-magpie/") || id.startsWith("sci-station-byok/") || modelIDs.includes(id))) {
      feedback("routes-status", text("请输入有效且不重复的路由 ID。", "Enter a distinct, valid ID for each route."));
      return;
    }
    if (routes.some(route => !route.members.length || route.members.some(id => !modelIDs.includes(id)))) {
      feedback("routes-status", text("每条路由至少需要一个已配置的模型。", "Each route needs at least one configured model."));
      return;
    }
    return save(routes.map((route, index) => ({id: ids[index], members: [...route.members]})));
  };

  return {
    setConfig(config, reset) {
      models = config.profiles.flatMap(profile => profile.models.map(model => [model.id, profile.name + " · " + model.model]));
      if (reset) routes = config.routes.map(route => ({id: route.id, members: [...route.members]}));
      redraw();
    },
    setLocked(locked) {
      disabled = locked;
      control("routing-fields").disabled = locked;
      control("routes-add").disabled = locked || !models.length;
    },
    localize: redraw,
  };
}
