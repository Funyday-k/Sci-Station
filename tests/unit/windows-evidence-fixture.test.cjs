"use strict";

const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {mkdtemp, readdir, rm} = require("node:fs/promises");
const {tmpdir} = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {assertIsolatedSubpath, buildEvidenceFixture, parseCLIArgs, runSmoke} = require("../windows/evidence-writeback-smoke.cjs");

test("Windows READ-001 Markdown evidence fixture enforces CRLF, supplementary Unicode, duplicate offsets, and hash-only replacement", () => {
  const fixture = buildEvidenceFixture();
  assert.ok(fixture.markdown.includes("\r\n"));
  assert.notEqual(fixture.markdown, fixture.replacementMarkdown);
  assert.equal(fixture.replacementMarkdown.length, fixture.markdown.length);
  assert.equal(fixture.sha256, createHash("sha256").update(Buffer.from(fixture.markdown, "utf8")).digest("hex"));
  assert.equal(fixture.replacementSha256, createHash("sha256").update(Buffer.from(fixture.replacementMarkdown, "utf8")).digest("hex"));
  assert.notEqual(fixture.replacementSha256, fixture.sha256);

  const normalized = fixture.markdown.replace(/\r\n/g, "\n");
  const normalizedReplacement = fixture.replacementMarkdown.replace(/\r\n/g, "\n");
  const firstUTF16 = normalized.indexOf(fixture.quote);
  const secondUTF16 = normalized.lastIndexOf(fixture.quote);
  assert.ok(firstUTF16 >= 0 && secondUTF16 > firstUTF16);

  // Supplementary-plane U+1F9EA occupies 2 UTF-16 code units but 1 Unicode rune.
  assert.equal(secondUTF16, fixture.offset + 1);
  assert.equal([...normalized].slice(fixture.offset, fixture.end).join(""), fixture.quote);
  assert.equal([...normalizedReplacement].slice(fixture.offset, fixture.end).join(""), fixture.quote);
  assert.equal(fixture.targetLine, 10);
  assert.equal(fixture.targetColumn, 1);
  assert.match(fixture.expectedStatus, /版本 1 · 第 10 行，第 1 列$/);
});

test("Windows READ-001 helper enforces disposable root containment and CLI mode parsing", () => {
  const root = path.resolve("SciStationSmoke-root");
  const inside = path.join(root, "evidence-workspace");
  const outside = path.resolve("other-workspace");
  assert.equal(assertIsolatedSubpath(root, inside, "--data-dir"), inside);
  assert.throws(() => assertIsolatedSubpath(root, root, "--data-dir"), /strictly inside disposable root/);
  assert.throws(() => assertIsolatedSubpath(root, outside, "--data-dir"), /strictly inside disposable root/);

  assert.deepEqual(parseCLIArgs(["--verify-window", "reg", "meta.json"]), {
    mode: "verify-window",
    registryArg: "reg",
    metadataPathArg: "meta.json"
  });
  assert.deepEqual(parseCLIArgs(["Sci-Station.exe", "--data-dir", "d", "--registry", "r", "--temp-parent", "t", "--metadata", "m"]), {
    mode: "smoke",
    binaryArg: "Sci-Station.exe",
    dataDirArg: "d",
    registryArg: "r",
    tempParentArg: "t",
    metadataPathArg: "m"
  });
});

test("Windows READ-001 runSmoke rejects out-of-root --data-dir before creating any scratch directory", async () => {
  let disposableRoot = null;
  let outsideDir = null;
  try {
    disposableRoot = await mkdtemp(path.join(tmpdir(), "sci-evidence-unit-root-"));
    outsideDir = await mkdtemp(path.join(tmpdir(), "sci-evidence-unit-outside-"));
    await assert.rejects(
      runSmoke({
        binaryArg: process.execPath,
        dataDirArg: outsideDir,
        tempParentArg: disposableRoot
      }),
      /strictly inside disposable root/
    );
    assert.deepEqual(await readdir(disposableRoot), [], "rejected arguments must leave zero scratch directories");
  } finally {
    const cleanups = await Promise.allSettled([
      disposableRoot ? rm(disposableRoot, {recursive: true, force: true}) : Promise.resolve(),
      outsideDir ? rm(outsideDir, {recursive: true, force: true}) : Promise.resolve()
    ]);
    const failed = cleanups.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
  }
});
