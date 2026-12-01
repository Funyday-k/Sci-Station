const graphPathOperations = ["reading", "method-lineage", "bridge"];

export function createGraphController({$, req, tell, text, markSource, action}) {
  let graphOwner = "", graphPreview = null, graphGeneration = 0, graphNodes = [];

  function clearGraphPreview() {
    graphPreview = null;
    $("graph-preview-panel").hidden = true;
    $("graph-preview-text").value = "";
  }

  function graphOperation() {
    const operation = $("graph-operation").value;
    const path = graphPathOperations.includes(operation);
    $("graph-focus-field").hidden = !path;
    $("graph-depth-field").hidden = !path;
    $("graph-target-field").hidden = operation !== "bridge";
    $("graph-direction-field").hidden = operation !== "method-lineage" && operation !== "bridge";
    const kind = {reading: "paper", "method-lineage": "method"}[operation];
    const focus = $("graph-node"), previous = focus.value;
    const candidates = graphNodes.filter(node => !kind || node.kind === kind);
    focus.replaceChildren(new Option("请选择", ""), ...candidates.map(n => new Option(n.label, n.id)));
    if (candidates.some(n => n.id === previous)) focus.value = previous;
    graphGeneration++;
    clearGraphPreview();
  }

  action("graph-nodes", async () => {
    const project = $("project").value;
    if (!project) throw Error("请先选择科研项目。");
    const ticket = ++graphGeneration;
    const graph = await req("/api/research/projects/" + encodeURIComponent(project) + "/graph");
    if (ticket !== graphGeneration || project !== $("project").value) return;
    graphNodes = graph.nodes.filter(n => n.kind !== "missing");
    $("graph-target").replaceChildren(new Option("请选择", ""), ...graphNodes.map(n => new Option(n.label, n.id)));
    if ($("graph-operation").value === "reading" && !graphNodes.some(n => n.kind === "paper")) $("graph-operation").value = "missing-core";
    graphOperation();
    $("graph-controls").hidden = false;
  });

  action("graph-preview", async () => {
    const project = $("project").value, focus = $("graph-node").value, operation = $("graph-operation").value;
    if (!project) throw Error("请先选择科研项目。");
    if (graphPathOperations.includes(operation) && !focus) throw Error("请选择项目图谱起点。");
    const ticket = ++graphGeneration;
    clearGraphPreview();
    const query = new URLSearchParams({operation});
    if (graphPathOperations.includes(operation)) {
      query.set("focus", focus);
      query.set("depth", $("graph-depth").value);
    }
    if (operation === "bridge") query.set("target", $("graph-target").value);
    if (operation === "bridge" || operation === "method-lineage") query.set("direction", $("graph-direction").value);
    const result = await req("/api/research/projects/" + encodeURIComponent(project) + "/graph/workflow?" + query);
    if (ticket !== graphGeneration || result.projectId !== $("project").value) return;
    graphPreview = result;
    $("graph-preview-text").value = result.excerpt;
    $("graph-preview-panel").hidden = false;
  });

  action("use-graph-preview", () => {
    if (!graphPreview || graphPreview.projectId !== $("project").value) throw Error("请先预览当前项目的图谱。");
    markSource(graphPreview);
    tell(text("图谱资料已加入当前消息。", "Graph evidence attached to this message."));
  });

  $("graph-operation").onchange = graphOperation;
  for (const id of ["graph-node", "graph-target", "graph-direction", "graph-depth"]) $(id).onchange = () => {
    graphGeneration++;
    clearGraphPreview();
  };

  return {
    resetForScope(id) {
      if (graphOwner !== id) {
        graphOwner = id;
        graphGeneration++;
        graphNodes = [];
        $("graph-controls").hidden = true;
        clearGraphPreview();
      }
    }
  };
}
