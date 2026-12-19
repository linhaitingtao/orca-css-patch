// Adds user CSS injection to an installed Windows Orca by editing only
// out/main/index.js inside resources\app.asar. Every other packed file keeps
// its exact bytes. Run through apply-css-patch.cmd or restore-original.cmd.
"use strict";

process.noAsar = true;

const crypto = require("node:crypto");
const fs = require("node:fs");

const MAIN = "out/main/index.js";
const MARKER = "[orca-css-patch v2]";
const ANY_MARKER = "[orca-css-patch";
const ANCHOR = "module.exports = require('./main-runtime.js')";

const CSS_SNIPPET = String.raw`// [orca-css-patch v2] Inject user CSS and make Orca's native title bar overlay transparent.
;(() => {
  try {
    const { app } = require('electron')
    const fs = require('node:fs')
    const path = require('node:path')
    const userData = process.env.ORCA_USER_DATA_PATH || app.getPath('userData')
    const cssPath = process.env.ORCA_USER_CSS || path.join(userData, 'custom.css')
    const watched = new Set()
    const states = new WeakMap()
    const overlayWrapped = new WeakSet()

    const wrapTitleBarOverlay = (window) => {
      if (!window || typeof window.setTitleBarOverlay !== 'function' || overlayWrapped.has(window)) return
      try {
        const original = window.setTitleBarOverlay
        window.setTitleBarOverlay = function (options) {
          if (!options || typeof options !== 'object') return original.call(window, options)
          return original.call(window, { ...options, color: '#00000000' })
        }
        overlayWrapped.add(window)
      } catch (error) {
        console.warn('[orca-css-patch] could not make the native title bar overlay transparent:', error)
      }
    }

    app.on('browser-window-created', (_event, window) => wrapTitleBarOverlay(window))

    const readCss = () => {
      try {
        return fs.readFileSync(cssPath, 'utf8')
      } catch {
        return ''
      }
    }

    const isAppPage = (contents) => {
      if (!contents || contents.isDestroyed?.() || contents.getType?.() !== 'window') return false
      try {
        const url = new URL(contents.getURL())
        if (url.protocol !== 'file:') return false
        return /\/app\.asar\/out\/renderer\/[^/]+\.html$/i.test(decodeURIComponent(url.pathname))
      } catch {
        return false
      }
    }

    const apply = async (contents) => {
      if (!isAppPage(contents)) return
      let state = states.get(contents)
      if (!state) {
        state = { generation: 0, key: null }
        states.set(contents, state)
      }
      const generation = ++state.generation
      const previous = state.key
      state.key = null
      if (previous) {
        try {
          await contents.removeInsertedCSS(previous)
        } catch {}
      }
      const css = readCss()
      if (!css || generation !== state.generation || !isAppPage(contents)) return
      try {
        const key = await contents.insertCSS(css, { cssOrigin: 'user' })
        if (generation !== state.generation || !isAppPage(contents)) {
          if (!contents.isDestroyed?.()) {
            try {
              await contents.removeInsertedCSS(key)
            } catch {}
          }
          return
        }
        state.key = key
      } catch (error) {
        console.warn('[orca-css-patch] could not inject custom.css:', error)
      }
    }

    const applyAll = () => {
      for (const contents of watched) void apply(contents)
    }

    app.on('web-contents-created', (_event, contents) => {
      if (contents.getType?.() !== 'window') return
      watched.add(contents)
      contents.once('destroyed', () => watched.delete(contents))
      contents.on('dom-ready', () => void apply(contents))
    })

    fs.watchFile(cssPath, { interval: 250 }, applyAll)
    app.once('will-quit', () => fs.unwatchFile(cssPath, applyAll))
  } catch (error) {
    console.warn('[orca-css-patch] failed to install user CSS injection:', error)
  }
})();
`;

const SNIPPET_BLOCK = /\/\/ \[orca-css-patch[^\n]*\n[\s\S]*?\n\}\)\(\);\n/;

const count = (source, text) => source.split(text).length - 1;

/** Returns the patched main entry, or null when this Orca build no longer matches. */
function patchSource(source) {
  if (source.includes(ANY_MARKER) || count(source, ANCHOR) !== 1) return null;
  return source.replace(ANCHOR, CSS_SNIPPET + ANCHOR);
}

/** Removes this patch; returns null when leftover patch code is still present. */
function unpatchSource(source) {
  const restored = source.replace(SNIPPET_BLOCK, "");
  return restored.includes(ANY_MARKER) ? null : restored;
}

function readArchive(file) {
  const buf = fs.readFileSync(file);
  const headerSize = buf.readUInt32LE(4);
  const jsonLen = buf.readUInt32LE(12);
  const header = JSON.parse(buf.subarray(16, 16 + jsonLen).toString("utf8"));
  return { buf, header, base: 8 + headerSize };
}

function findEntry(header, inner) {
  let node = header;
  for (const part of inner.split("/")) {
    node = node && node.files ? node.files[part] : undefined;
  }
  return node;
}

function readEntry(archive, entry) {
  const start = archive.base + Number(entry.offset);
  return archive.buf.subarray(start, start + entry.size);
}

/** Rewrites the archive with one file replaced; every other packed file keeps its bytes and order. */
function writeArchive(archive, inner, data) {
  const entries = [];
  (function walk(node, prefix) {
    for (const [name, entry] of Object.entries(node.files)) {
      const filePath = prefix ? `${prefix}/${name}` : name;
      if (entry.files) walk(entry, filePath);
      else if (!entry.unpacked && !entry.link) entries.push([filePath, entry]);
    }
  })(archive.header, "");
  entries.sort((a, b) => Number(a[1].offset) - Number(b[1].offset));

  const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
  const chunks = [];
  let offset = 0;
  for (const [filePath, entry] of entries) {
    let bytes = readEntry(archive, entry);
    if (filePath === inner) {
      bytes = data;
      entry.size = bytes.length;
      if (entry.integrity) {
        const blockSize = entry.integrity.blockSize;
        const blocks = [];
        for (let i = 0; i < bytes.length; i += blockSize) {
          blocks.push(sha(bytes.subarray(i, i + blockSize)));
        }
        entry.integrity = { ...entry.integrity, hash: sha(bytes), blocks };
      }
    }
    entry.offset = String(offset);
    offset += bytes.length;
    chunks.push(bytes);
  }

  const json = Buffer.from(JSON.stringify(archive.header), "utf8");
  const padded = (json.length + 3) & ~3;
  const headerPickle = Buffer.alloc(8 + padded);
  headerPickle.writeUInt32LE(4 + padded, 0);
  headerPickle.writeUInt32LE(json.length, 4);
  json.copy(headerPickle, 8);
  const sizePickle = Buffer.alloc(8);
  sizePickle.writeUInt32LE(4, 0);
  sizePickle.writeUInt32LE(headerPickle.length, 4);
  return Buffer.concat([sizePickle, headerPickle, ...chunks]);
}

/** Writes beside app.asar and swaps it in; refuses while Orca holds the file open. */
function replaceArchive(asarPath, bytes, backup) {
  const next = `${asarPath}.new`;
  fs.writeFileSync(next, bytes);
  try {
    if (backup) fs.renameSync(asarPath, `${asarPath}.bak`);
    fs.renameSync(next, asarPath);
    return null;
  } catch (error) {
    if (fs.existsSync(next)) fs.unlinkSync(next);
    return error;
  }
}

const PATCH_VERSION = MARKER.match(/v\d+/)[0];

const MESSAGES = {
  zh: {
    missing: (file) => `找不到 app.asar：${file}`,
    unknownVersion: "未知版本",
    noMain: (version) => `Orca ${version}：没找到 ${MAIN}，没有做任何修改。`,
    notPatched: (version) => `Orca ${version} 没有打过 CSS 注入补丁，不需要还原。`,
    unpatchFailed: (version) => `Orca ${version}：没能干净地移除补丁，没有做任何修改。重新安装 Orca 可以得到原版。`,
    restoreDryRun: (version) => `Orca ${version} 可以还原（--dry-run，未写入）。`,
    restored: (version) => `Orca ${version} 已还原为原版。`,
    upToDate: (version) => `Orca ${version} 已经是最新的 CSS 注入补丁，不需要再打。`,
    mismatch: (version) => `Orca ${version} 的主进程入口变了，补丁对不上，没有做任何修改。`,
    dryRun: (version) => `Orca ${version} 可以打补丁（--dry-run，未写入）。`,
    busy: "Orca 正在运行并占用了 app.asar。请完全退出 Orca 后再运行一次。",
    upgraded: (version) => `Orca ${version} 的 CSS 注入补丁已升级到 ${PATCH_VERSION}。重新打开 Orca 即可生效。`,
    applied: (version) =>
      `Orca ${version} 已打上 CSS 注入补丁，原文件备份为 app.asar.bak。重新打开 Orca 即可生效。`,
    where: "把 CSS 写入 %APPDATA%\\orca\\custom.css；修改后会自动重新注入。",
  },
  en: {
    missing: (file) => `Can't find app.asar: ${file}`,
    unknownVersion: "(unknown version)",
    noMain: (version) => `Orca ${version}: ${MAIN} not found. Nothing was changed.`,
    notPatched: (version) => `Orca ${version} isn't patched. Nothing to restore.`,
    unpatchFailed: (version) =>
      `Orca ${version}: couldn't remove the patch cleanly. Nothing was changed. Reinstalling Orca gives the original.`,
    restoreDryRun: (version) => `Orca ${version} can be restored (--dry-run, nothing written).`,
    restored: (version) => `Orca ${version} is back to the original.`,
    upToDate: (version) => `Orca ${version} already has the latest CSS injection patch.`,
    mismatch: (version) =>
      `Orca ${version} changed the main-process entry this patch relies on. Nothing was changed.`,
    dryRun: (version) => `Orca ${version} can be patched (--dry-run, nothing written).`,
    busy: "Orca is running and holds app.asar open. Quit Orca fully, then run this again.",
    upgraded: (version) => `Orca ${version}: CSS injection patch updated to ${PATCH_VERSION}. Reopen Orca to use it.`,
    applied: (version) => `Orca ${version} is patched. The original is saved as app.asar.bak. Reopen Orca to use it.`,
    where: "Put CSS in %APPDATA%\\orca\\custom.css; changes are re-injected automatically.",
  },
};

function systemLanguage() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith("zh") ? "zh" : "en";
  } catch {
    return "en";
  }
}

function run(args, log = console.log, language = systemLanguage()) {
  const say = MESSAGES[language] || MESSAGES.en;
  const asarPath = args[0];
  const restore = args.includes("--restore");
  const dryRun = args.includes("--dry-run");
  if (!asarPath || !fs.existsSync(asarPath)) {
    log(say.missing(asarPath));
    return 1;
  }
  const archive = readArchive(asarPath);
  const pkgEntry = findEntry(archive.header, "package.json");
  const version = pkgEntry
    ? JSON.parse(readEntry(archive, pkgEntry).toString("utf8")).version
    : say.unknownVersion;
  const mainEntry = findEntry(archive.header, MAIN);
  if (!mainEntry || mainEntry.unpacked) {
    log(say.noMain(version));
    return 1;
  }
  const source = readEntry(archive, mainEntry).toString("utf8");
  const patchedBefore = source.includes(ANY_MARKER);

  if (restore) {
    if (!patchedBefore) {
      log(say.notPatched(version));
      return 0;
    }
    const original = unpatchSource(source);
    if (original === null) {
      log(say.unpatchFailed(version));
      return 1;
    }
    if (dryRun) {
      log(say.restoreDryRun(version));
      return 0;
    }
    const error = replaceArchive(asarPath, writeArchive(archive, MAIN, Buffer.from(original, "utf8")), false);
    if (error) {
      log(say.busy, `(${error.code || error.message})`);
      return 1;
    }
    log(say.restored(version));
    return 0;
  }

  if (source.includes(MARKER)) {
    log(say.upToDate(version));
    return 0;
  }
  const base = patchedBefore ? unpatchSource(source) : source;
  const patched = base === null ? null : patchSource(base);
  if (patched === null) {
    log(say.mismatch(version));
    return 1;
  }
  if (dryRun) {
    log(say.dryRun(version));
    return 0;
  }
  const error = replaceArchive(asarPath, writeArchive(archive, MAIN, Buffer.from(patched, "utf8")), !patchedBefore);
  if (error) {
    log(say.busy, `(${error.code || error.message})`);
    return 1;
  }
  log(patchedBefore ? say.upgraded(version) : say.applied(version));
  log(say.where);
  return 0;
}

module.exports = {
  CSS_SNIPPET,
  patchSource,
  unpatchSource,
  readArchive,
  writeArchive,
  findEntry,
  readEntry,
  run,
};

if (require.main === module) process.exitCode = run(process.argv.slice(2));
