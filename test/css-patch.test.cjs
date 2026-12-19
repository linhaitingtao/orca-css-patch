"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

const tool = require("../css-patch.cjs");

const MAIN = "out/main/index.js";
const ORIGINAL_MAIN = [
  "/* orca entry prelude */",
  "module.exports = require('./main-runtime.js')",
  "",
].join("\n");

function buildArchive(files) {
  const header = { files: {} };
  const chunks = [];
  let offset = 0;
  for (const [filePath, content] of Object.entries(files)) {
    const parts = filePath.split("/");
    let node = header;
    for (const part of parts.slice(0, -1)) {
      node.files[part] ??= { files: {} };
      node = node.files[part];
    }
    const name = parts.at(-1);
    if (content === null) {
      node.files[name] = { size: 4, unpacked: true };
      continue;
    }
    const bytes = Buffer.from(content);
    const hash = crypto.createHash("sha256").update(bytes).digest("hex");
    node.files[name] = {
      size: bytes.length,
      offset: String(offset),
      integrity: { algorithm: "SHA256", hash, blockSize: 4194304, blocks: [hash] },
    };
    offset += bytes.length;
    chunks.push(bytes);
  }
  const json = Buffer.from(JSON.stringify(header));
  const padded = (json.length + 3) & ~3;
  const pickle = Buffer.alloc(8 + padded);
  pickle.writeUInt32LE(4 + padded, 0);
  pickle.writeUInt32LE(json.length, 4);
  json.copy(pickle, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(pickle.length, 4);
  return Buffer.concat([size, pickle, ...chunks]);
}

function readFile(asarPath, inner) {
  const archive = tool.readArchive(asarPath);
  return tool.readEntry(archive, tool.findEntry(archive.header, inner)).toString("utf8");
}

function makeInstall(main) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-css-patch-"));
  const asarPath = path.join(dir, "app.asar");
  fs.writeFileSync(
    asarPath,
    buildArchive({
      "out/main/main-runtime.js": "module.exports = {};\n",
      [MAIN]: main,
      "out/renderer/index.html": "<!doctype html>\n",
      "package.json": JSON.stringify({ name: "orca", version: "1.4.313" }),
      "zz-last.txt": "after main\n",
    }),
  );
  return asarPath;
}

function runTool(args, language = "zh") {
  const lines = [];
  const code = tool.run(args, (...parts) => lines.push(parts.join(" ")), language);
  return { code, output: lines.join("\n") };
}

test("patches the main entry and reverses cleanly", () => {
  const patched = tool.patchSource(ORIGINAL_MAIN);
  assert.ok(patched.includes("[orca-css-patch v2]"));
  assert.equal(tool.unpatchSource(patched), ORIGINAL_MAIN);
});

test("refuses a build whose entry no longer matches", () => {
  assert.equal(tool.patchSource("module.exports = require('./other.js')\n"), null);
  assert.equal(tool.patchSource(`${ORIGINAL_MAIN}${ORIGINAL_MAIN}`), null);
});

test("applies to an install, keeps a backup, and leaves other files untouched", () => {
  const asarPath = makeInstall(ORIGINAL_MAIN);
  const before = fs.readFileSync(asarPath);
  const first = runTool([asarPath]);
  assert.equal(first.code, 0, first.output);
  assert.ok(readFile(asarPath, MAIN).startsWith("/* orca entry prelude */\n// [orca-css-patch v2]"));
  assert.equal(fs.readFileSync(`${asarPath}.bak`).compare(before), 0);
  assert.equal(readFile(asarPath, "zz-last.txt"), "after main\n");

  const patchedBytes = fs.readFileSync(asarPath);
  const again = runTool([asarPath]);
  assert.equal(again.code, 0, again.output);
  assert.equal(fs.readFileSync(asarPath).compare(patchedBytes), 0);

  const restored = runTool([asarPath, "--restore"]);
  assert.equal(restored.code, 0, restored.output);
  assert.equal(readFile(asarPath, MAIN), ORIGINAL_MAIN);
  fs.rmSync(path.dirname(asarPath), { recursive: true, force: true });
});

test("upgrades an existing v1 patch without replacing the original backup", () => {
  const asarPath = makeInstall(ORIGINAL_MAIN);
  const original = fs.readFileSync(asarPath);
  fs.writeFileSync(`${asarPath}.bak`, original);
  const archive = tool.readArchive(asarPath);
  const v1Source = tool
    .patchSource(ORIGINAL_MAIN)
    .replace("[orca-css-patch v2]", "[orca-css-patch v1]");
  fs.writeFileSync(asarPath, tool.writeArchive(archive, MAIN, Buffer.from(v1Source)));

  const result = runTool([asarPath]);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /升级到 v2/);
  assert.ok(readFile(asarPath, MAIN).includes("[orca-css-patch v2]"));
  assert.equal(fs.readFileSync(`${asarPath}.bak`).compare(original), 0);
  fs.rmSync(path.dirname(asarPath), { recursive: true, force: true });
});

test("injects custom.css into app windows and skips other pages", async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "orca-css-userdata-"));
  const cssPath = path.join(userData, "custom.css");
  fs.writeFileSync(cssPath, ":root { --first: 1; }\n");

  const app = new EventEmitter();
  app.getPath = () => userData;
  const inserted = [];
  const removed = [];

  class FakeContents extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      this.nextKey = 0;
    }
    getType() {
      return "window";
    }
    getURL() {
      return this.url;
    }
    isDestroyed() {
      return false;
    }
    insertCSS(css, options) {
      const key = `css-${++this.nextKey}`;
      inserted.push({ key, css, options });
      return Promise.resolve(key);
    }
    removeInsertedCSS(key) {
      removed.push(key);
      return Promise.resolve();
    }
  }

  const fakeRequire = (id) => (id === "electron" ? { app } : require(id));
  vm.runInNewContext(tool.CSS_SNIPPET, {
    require: fakeRequire,
    process: { env: { ORCA_USER_DATA_PATH: userData } },
    console,
    URL,
  });

  try {
    const appWindow = new FakeContents(
      "file:///C:/Users/me/AppData/Local/Programs/orca/resources/app.asar/out/renderer/index.html",
    );
    const webPage = new FakeContents("https://example.com/");
    app.emit("web-contents-created", {}, appWindow);
    app.emit("web-contents-created", {}, webPage);
    appWindow.emit("dom-ready");
    webPage.emit("dom-ready");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].css, ":root { --first: 1; }\n");
    assert.deepEqual(JSON.parse(JSON.stringify(inserted[0].options)), { cssOrigin: "user" });

    fs.writeFileSync(cssPath, ":root { --second: 2; }\n");
    const deadline = Date.now() + 2500;
    while (inserted.length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(inserted.length, 2, "editing custom.css should re-inject it");
    assert.equal(inserted[1].css, ":root { --second: 2; }\n");
    assert.ok(removed.includes("css-1"));
  } finally {
    app.emit("will-quit");
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test("forces the native title bar overlay transparent while preserving its icon color and height", () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "orca-css-overlay-"));
  const app = new EventEmitter();
  app.getPath = () => userData;
  const calls = [];
  const fakeRequire = (id) => (id === "electron" ? { app } : require(id));

  vm.runInNewContext(tool.CSS_SNIPPET, {
    require: fakeRequire,
    process: { env: { ORCA_USER_DATA_PATH: userData } },
    console,
    URL,
  });

  try {
    const window = {
      setTitleBarOverlay(options) {
        calls.push(options);
      },
    };
    app.emit("browser-window-created", {}, window);
    window.setTitleBarOverlay({
      color: "#18181b",
      symbolColor: "#ffffff",
      height: 35,
    });
    window.setTitleBarOverlay({
      color: "#ffffff",
      symbolColor: "#0a0a0a",
      height: 44,
    });

    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      { color: "#00000000", symbolColor: "#ffffff", height: 35 },
      { color: "#00000000", symbolColor: "#0a0a0a", height: 44 },
    ]);
  } finally {
    app.emit("will-quit");
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
