import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

async function verifyVaultAccess(isMobile) {
  const bundle = await build({ entryPoints: ["src/main.ts"], bundle: true, write: false,
    platform: "node", format: "cjs", target: "es2022", external: ["obsidian"] });
  class Plugin {
    loadData() { return { path: 42, order: "descending" }; }
    registerView() {}
    addRibbonIcon() {}
    addCommand() {}
    addSettingTab() {}
  }
  class TFile {}
  const api = { Plugin, TFile, Platform: { isMobile, isDesktopApp: !isMobile },
    getLanguage: () => "en", Modal: class {}, PluginSettingTab: class {}, ItemView: class {},
    AbstractInputSuggest: class {}, SuggestModal: class {} };
  const module = { exports: {} };
  runInNewContext(bundle.outputFiles[0].text, { module, require: name => {
    assert.equal(name, "obsidian");
    return api;
  } });
  const file = new TFile();
  let text = "---\n# 10\n---\n# 11\r\n## 2026-12-04 12:00:00\r\n```\r\n# 12\r\n```\r\n# 13\r\n中文😀";
  const plugin = new module.exports.default();
  plugin.app = { loadLocalStorage: () => 1, workspace: { getLeavesOfType: () => [] },
    vault: { getAbstractFileByPath: () => file, cachedRead: async () => text,
      process: async (_file, change) => { text = change(text); },
      append: async (_file, suffix) => { text += suffix; } } };
  await plugin.onload();
  assert.equal(plugin.path, "Short Notes.md");
  assert.equal(plugin.order, "descending");
  const controller = new AbortController();
  const notes = () => plugin.storage.notes(plugin.path, controller.signal, globalThis);
  const ids = async () => {
    const result = [];
    for await (const note of notes()) result.push(note.id);
    return result;
  };
  assert.deepEqual(await ids(), ["13", "11"]);
  const cursor = notes();
  const latest = (await cursor.next()).value;
  assert.equal(latest.body, "中文😀");
  await plugin.storage.save(plugin.path, "updated", latest);
  assert.match(text, /updated/);
  await plugin.storage.save(plugin.path, "new");
  assert.equal((await ids()).length, 3);
  await plugin.storage.remove(plugin.path, { ...latest, body: "updated" });
  assert.equal((await ids()).includes("13"), false);
  controller.abort();
  assert.equal((await cursor.next()).done, true);
}

test("mobile bundle uses the vault without Node modules or Buffer", () => verifyVaultAccess(true));
test("desktop bundle uses the same vault-only storage path", () => verifyVaultAccess(false));
