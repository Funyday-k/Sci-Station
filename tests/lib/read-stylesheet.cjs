"use strict";

const fs = require("node:fs");
const path = require("node:path");

function readStylesheet(file) {
  return fs.readFileSync(file, "utf8").replace(/^@import url\(['"](\.\/[^'"]+)['"]\);\r?\n?/gm,
    (_, relative) => readStylesheet(path.resolve(path.dirname(file), relative)));
}

module.exports = {readStylesheet};
