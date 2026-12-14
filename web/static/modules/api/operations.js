const methods = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

function isObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

export function groupsFor(contract) {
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
      groups.get(tag).push(operationInfo(contract, path, method, operation, pathParameters));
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
  return [...parameters.values()].map(({name, in: location, required}) => ({name, location, required: Boolean(required)}));
}

function mediaTypes(value) {
  return isObject(value?.content) ? Object.keys(value.content) : [];
}

function operationInfo(contract, path, method, operation, pathParameters) {
  const request = component(contract, "requestBodies", operation.requestBody);
  const responses = isObject(operation.responses) ? Object.entries(operation.responses) : [];
  const responseTypes = new Set(responses.filter(([status]) => /^2(?:\d\d|XX)$/.test(status))
    .flatMap(([, result]) => mediaTypes(component(contract, "responses", result))));
  return {
    path,
    method: method.toUpperCase(),
    summary: [operation.summary, operation.operationId].find(value => typeof value === "string" && value) ?? "",
    parameters: parametersFor(contract, pathParameters, operation),
    requestTypes: mediaTypes(request),
    requestRequired: Boolean(request?.required),
    statuses: responses.map(([status]) => status),
    responseTypes: [...responseTypes],
  };
}
