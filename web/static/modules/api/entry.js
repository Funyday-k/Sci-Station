import { requestJSON } from "../shared/http.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { groupsFor } from "./operations.js";

const { text } = SciStationI18n;

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function operationRow(operation) {
  const row = element("tr");
  const endpoint = element("td");
  endpoint.append(element("span", operation.method, "method"), " ", element("code", operation.path));

  const summary = element("td", operation.summary);
  if (operation.parameters.length) {
    const parameters = operation.parameters.map(({name, location, required}) =>
      `${name} (${location}${required ? text("，必填", ", required") : ""})`);
    summary.append(element("br"), text("参数：", "Parameters: "), parameters.join(", "));
  }
  if (operation.requestTypes.length) {
    summary.append(element("br"), text("请求体：", "Body: "), operation.requestTypes.join(", "),
      operation.requestRequired ? text("（必填）", " (required)") : "");
  }

  const response = element("td", operation.statuses.join(", "));
  if (operation.responseTypes.length) response.append(element("br"), operation.responseTypes.join(", "));
  row.append(endpoint, summary, response);
  return row;
}

function renderGroups(container, groups) {
  const fragment = document.createDocumentFragment();
  for (const [tag, operations] of groups) {
    const wrapper = element("div", null, "table-wrap");
    const table = element("table");
    const head = element("thead");
    const headings = element("tr");
    for (const label of [text("方法与路径", "Method and path"), text("操作与请求", "Operation and request"), text("响应", "Responses")]) {
      const cell = element("th", label);
      cell.setAttribute("scope", "col");
      headings.append(cell);
    }
    head.append(headings);
    const rows = element("tbody");
    for (const operation of operations) rows.append(operationRow(operation));
    table.append(element("caption", tag || text("其他操作", "Other operations")), head, rows);
    wrapper.append(table);
    fragment.append(wrapper);
  }
  container.replaceChildren(fragment);
}

export async function loadOperations(container, status) {
  let groups, failed;
  function update() {
    status.textContent = failed ? text(
      "无法加载接口列表。请使用上方链接打开或下载 OpenAPI 契约。",
      "Could not load the operation list. Open or download the OpenAPI contract using the links on this page."
    ) : groups ? "" : text("正在加载 OpenAPI 契约…", "Loading the OpenAPI contract…");
    if (groups) renderGroups(container, groups);
  }
  window.addEventListener("sci:language", update);
  update();
  try {
    groups = groupsFor(await requestJSON("/openapi.json"));
  } catch {
    failed = true;
  }
  update();
}

const container = document.getElementById("api-operations");
const status = document.getElementById("api-operations-status");
if (container && status) loadOperations(container, status);
