import { ui } from "./i18n.ts";
import { App, FileSystemAdapter, MarkdownView, Platform, TFile, normalizePath } from "obsidian";
import { appendRecord, deleteChange, editChange, parseRecord, snowflakeGenerator, starts } from "./notes.ts";
import type { Change, Note } from "./notes.ts";
import { readReverse } from "./reader.ts";
import type { Checkpoint } from "./reader.ts";

export const DEFAULT_PATH = "Short Notes.md";

export function notePath(input: string): string {
  const raw = input.trim().replace(/\\/g, "/");
  if (!raw || raw.startsWith("/") || /^[a-z]:/i.test(raw) || raw.split("/").includes("..") ||
      !/[^/]\.md$/i.test(raw)) throw new Error(ui.invalidPath);
  return normalizePath(raw);
}

export class Storage {
  private app: App;
  private writes: Promise<void> = Promise.resolve();
  private cache?: { version: string; points?: Checkpoint[] };

  private nextId: (now: number) => string;

  constructor(app: App) {
    this.app = app;
    const key = "short-notes-worker-id";
    let worker = app.loadLocalStorage(key);
    if (!Number.isInteger(worker) || worker < 0 || worker > 1023) {
      worker = crypto.getRandomValues(new Uint16Array(1))[0] % 1024;
      app.saveLocalStorage(key, worker);
    }
    this.nextId = snowflakeGenerator(worker);
  }

  async *notes(path: string, signal: AbortSignal): AsyncGenerator<Note> {
    const { vault } = this.app;
    const file = vault.getAbstractFileByPath(path);
    if (!file) return;
    if (!(file instanceof TFile)) throw new Error(ui.pathIsFolder);
    if (Platform.isMobile || !Platform.isDesktopApp || !(vault.adapter instanceof FileSystemAdapter)) {
      if (signal.aborted) return;
      const text = await vault.cachedRead(file);
      if (signal.aborted) return;
      const offsets = starts(text);
      for (let i = offsets.length - 1; i >= 0 && !signal.aborted; i--) {
        const { id, time, body } = parseRecord(text.slice(offsets[i], offsets[i + 1]));
        yield { id, time, body };
      }
      return;
    }
    // Obsidian Mobile has no Node runtime. Load the desktop reader's file API only here.
    const { open } = require("node:fs/promises") as typeof import("node:fs/promises");
    const handle = await open(vault.adapter.getFullPath(path), "r");
    try {
      const stat = await handle.stat({ bigint: true });
      const version = [path, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
      if (this.cache?.version !== version) this.cache = { version };
      const source = {
        size: Number(stat.size),
        read: async (from: number, to: number) => {
          const bytes = Buffer.allocUnsafe(to - from);
          let done = 0;
          while (done < bytes.length) {
            signal.throwIfAborted();
            const { bytesRead } = await handle.read(bytes, done, bytes.length - done, from + done);
            if (!bytesRead) throw new Error(ui.changedWhileReading);
            done += bytesRead;
          }
          return bytes;
        },
      };
      yield* readReverse(source, this.cache, signal);
    } finally {
      await handle.close();
    }
  }

  save(path: string, draft: string, original?: Note): Promise<void> {
    if (original) return this.enqueue(path, text => editChange(text, original, draft));
    const date = new Date();
    return this.enqueue(path, text => ({
      from: text.length, to: text.length, insert: appendRecord(text, draft, date, this.nextId),
    }), true);
  }

  remove(path: string, original: Note): Promise<void> {
    return this.enqueue(path, text => deleteChange(text, original));
  }

  private enqueue(path: string, change: (text: string) => Change, append = false) {
    const write = this.writes.then(() => this.write(path, change, append));
    this.writes = write.catch(() => {});
    return write;
  }

  private async write(path: string, change: (text: string) => Change, append = false) {
    const { workspace, vault } = this.app;
    let file = vault.getAbstractFileByPath(path);
    if (!file) {
      if (!append) throw new Error(ui.sourceMoved);
      const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
      if (parent && !vault.getAbstractFileByPath(parent)) await vault.createFolder(parent);
      // Another writer may have created it while the folder was being created.
      file = vault.getAbstractFileByPath(path);
      if (!file) {
        await vault.create(path, change("").insert);
        return;
      }
    }
    if (!(file instanceof TFile)) throw new Error(ui.pathIsFolder);

    const views = workspace.getLeavesOfType("markdown").map(leaf => leaf.view)
      .filter((v): v is MarkdownView => v instanceof MarkdownView && v.file === file && v.getMode() === "source");
    const view = views[0];
    if (view) {
      const text = view.editor.getValue();
      if (views.some(v => v.editor.getValue() !== text)) throw new Error(ui.editorsOutOfSync);
      const { from, to, insert } = change(text);
      view.editor.replaceRange(insert, view.editor.offsetToPos(from), view.editor.offsetToPos(to));
      try {
        await view.save();
      } catch (error) {
        // A failed disk save can leave the attempted change in the editor buffer.
        // Roll back only if no one has typed since, so retrying cannot append twice.
        const edited = text.slice(0, from) + insert + text.slice(to);
        if (view.editor.getValue() === edited) {
          view.editor.replaceRange(text.slice(from, to), view.editor.offsetToPos(from), view.editor.offsetToPos(from + insert.length));
        }
        throw error;
      }
    } else if (!append) {
      await vault.process(file, text => {
        const { from, to, insert } = change(text);
        return text.slice(0, from) + insert + text.slice(to);
      });
    } else {
      // Check the existing Markdown context; only append the new bytes on disk.
      await vault.append(file, change(await vault.cachedRead(file)).insert);
    }
  }
}
