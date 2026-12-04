import { requestJSON } from "../shared/http.js";
import { SciStationI18n } from "../shared/interface-language.js";

const methods = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);
const { text } = SciStationI18n;

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function isObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function groupsFor(contract) {
  if (!/^3\.1\./.test(contract?.openapi) || !isObject(contract.paths)) {
    throw new Error("Invalid OpenAPI 3.1 contract");
  }
  const groups = new Map();
  for (const [path, fields] of Object.entries(contract.paths)) {
    if (!path.startsWith("/") || !isObject(fields)) continue;
    const pathParameters = Array.isArray(fields.parameters) ? fields.parameters : [];
    for (const [method, operation] of Object.entries(fields)) {
      if (!methods.has(method) || !isObject(operation)) continue;
      const tag = typeof operation.tags?.[0] === "string" ? operation.tags[0] : "";
      if (!groups.has(tag)) groups.set(tag, []);
      groups.get(tag).push({path, method, operation, pathParameters});
    }
  }
  if (!groups.size) throw new Error("No OpenAPI operations");
  return groups;
}

function component(contract, kind, value) {
  const ref = value?.$ref;
  const prefix = `#/components/${kind}/`;
  if (typeof ref !== "string" || !ref.startsWith(prefix)) return value;
  const key = ref.slice(prefix.length).replaceAll("~1", "/").replaceAll("~0", "~");
  const entries = contract.components?.[kind];
  return entries && Object.hasOwn(entries, key) ? entries[key] : undefined;
}

function parametersFor(contract, pathParameters, operation) {
  const parameters = new Map();
  const extra = Array.isArray(operation.parameters) ? operation.parameters : [];
  for (const entry of [...pathParameters, ...extra]) {
    const parameter = component(contract, "parameters", entry);
    if (typeof parameter?.name !== "string" || typeof parameter.in !== "string") continue;
    parameters.set(`${parameter.in}:${parameter.name}`, parameter);
  }
  return [...parameters.values()].map(({name, in: location, required}) =>
    `${name} (${location}${required ? text("，必填", ", required") : ""})`);
}

function mediaTypes(value) {
  return isObject(value?.content) ? Object.keys(value.content) : [];
}

function operationRow(contract, {path, method, operation, pathParameters}) {
  const row = element("tr");
  const endpoint = element("td");
  endpoint.append(element("span", method.toUpperCase(), "method"), " ", element("code", path));

  const summary = element("td", operation.summary || operation.operationId);
  const parameters = parametersFor(contract, pathParameters, operation);
  if (parameters.length) {
    summary.append(element("br"), text("参数：", "Parameters: "), parameters.join(", "));
  }
  const request = component(contract, "requestBodies", operation.requestBody);
  const requestTypes = mediaTypes(request);
  if (requestTypes.length) {
    summary.append(element("br"), text("请求体：", "Body: "), requestTypes.join(", "),
      request.required ? text("（必填）", " (required)") : "");
  }

  const response = element("td");
  const responses = isObject(operation.responses) ? Object.entries(operation.responses) : [];
  response.textContent = responses.map(([status]) => status).join(", ");
  const responseTypes = new Set(responses.filter(([status]) => /^2(?:\d\d|XX)$/.test(status))
    .flatMap(([, result]) => mediaTypes(component(contract, "responses", result))));
  if (responseTypes.size) response.append(element("br"), [...responseTypes].join(", "));
  row.append(endpoint, summary, response);
  return row;
}

function renderGroups(container, contract, groups) {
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
    for (const operation of operations) rows.append(operationRow(contract, operation));
    table.append(element("caption", tag || text("其他操作", "Other operations")), head, rows);
    wrapper.append(table);
    fragment.append(wrapper);
  }
  container.replaceChildren(fragment);
}

export async function loadOperations(container, status) {
  let contract, groups, failed;
  function update() {
    status.textContent = failed ? text(
      "无法加载接口列表。请使用上方链接打开或下载 OpenAPI 契约。",
      "Could not load the operation list. Open or download the OpenAPI contract using the links on this page."
    ) : groups ? "" : text("正在加载 OpenAPI 契约…", "Loading the OpenAPI contract…");
    if (groups) renderGroups(container, contract, groups);
  }
  window.addEventListener("sci:language", update);
  update();
  try {
    contract = await requestJSON("/openapi.json");
    groups = groupsFor(contract);
  } catch {
    failed = true;
  }
  update();
}

const container = document.getElementById("api-operations");
const status = document.getElementById("api-operations-status");
if (container && status) loadOperations(container, status);
