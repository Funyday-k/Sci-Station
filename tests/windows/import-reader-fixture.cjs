"use strict";

// Import into the already running packaged window's disposable workspace.
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {readFile, readdir} = require("node:fs/promises");
const path = require("node:path");
const {sourcePDF} = require("../smoke/macos/workstation-workflow-smoke.cjs");

async function main() {
  const [registry] = process.argv.slice(2);
  assert.match(path.basename(path.dirname(registry)), /^SciStationSmoke-[0-9a-f]{32}$/i);
  assert.equal(path.basename(registry), "registry");
  const tickets = (await readdir(registry)).filter(name => /^port-[0-9]+$/.test(name));
  assert.equal(tickets.length, 1, "Expected one workspace in the isolated window registry");
  const workspaceID = (await readFile(path.join(registry, tickets[0]), "utf8")).trim();
  assert.ok(workspaceID);
  const origin = "http://127.0.0.1:" + Number(tickets[0].slice("port-".length));
  const options = {redirect: "error", signal: AbortSignal.timeout(45000)};
  const workspaceResponse = await fetch(origin + "/api/workspace", options);
  assert.equal(workspaceResponse.status, 200);
  const workspace = await workspaceResponse.json();
  assert.equal(workspace.id, workspaceID);
  assert.equal(workspace.desktop, true, "The fixture belongs to the native window's service");

  const pdf = sourcePDF();
  const title = "Sci-Station native reader fixture";
  const multipart = new FormData();
  multipart.append("metadata", JSON.stringify({title, skip_metadata_lookup: true}));
  multipart.append("file", new Blob([pdf], {type: "application/pdf"}), "native-reader.pdf");
  const upload = await fetch(origin + "/api/research/papers", {...options, method: "POST",
    headers: {Origin: origin, "X-Sci-Station": "1"}, body: multipart});
  assert.equal(upload.status, 201, "Local PDF import returned HTTP " + upload.status);
  const paper = await upload.json();
  assert.equal(paper.title, title);
  assert.equal(paper.file_sha256, createHash("sha256").update(pdf).digest("hex"));
  // This passage occurs only inside the PDF content stream, never its metadata.
  console.log(JSON.stringify({id: paper.id, title, passage: "First page: a different passage."}));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
