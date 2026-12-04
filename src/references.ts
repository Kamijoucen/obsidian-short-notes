import { App, Notice, SuggestModal, TFile } from "obsidian";
import { errorMessage, ui } from "./i18n.ts";
import type ShortNotes from "./main.ts";
import { starts, type Note } from "./notes.ts";

// Aliases share a line with the link. Flatten nested links and remove their delimiters.
function aliasFor(note: Note) {
  const line = note.body.trimStart().split(/\r?\n/, 1)[0]
    .replace(/!?\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (_match: string, target: string, label?: string) => label ?? target)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[[\]|\\`<>]/g, "").trim();
  const chars = Array.from(line || note.time || note.id);
  return chars.length > 48 ? chars.slice(0, 48).join("") + "…" : chars.join("");
}

export async function noteReference(app: App, path: string, note: Note, sourcePath?: string) {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) throw new Error(ui.sourceMoved);
  const headings = app.metadataCache.getFileCache(file)?.headings;
  const matches = headings?.filter(h => h.heading === note.id);
  if (matches?.length && (matches.length !== 1 || matches[0].level !== 1)) throw new Error(ui.anchorConflict);
  if (!matches?.length) {
    // The timeline can receive a file change before Obsidian finishes indexing its headings.
    const text = await app.vault.cachedRead(file);
    const count = starts(text).filter(i => text.startsWith(note.id, i + 2) &&
      !/\d/.test(text.charAt(i + 2 + note.id.length))).length;
    if (count !== 1) throw new Error(ui.anchorConflict);
  }
  const alias = aliasFor(note);
  const anchor = "#" + note.id;
  const link = app.fileManager.generateMarkdownLink(file, sourcePath ?? "", anchor, alias);
  if (sourcePath !== undefined) return link;
  // The clipboard can be pasted in any folder, even one containing a file of the same name.
  if (link.startsWith("[[")) return "[[/" + file.path.slice(0, -3) + anchor + "|" + alias + "]]";
  const absolute = file.path.split("/").map(part => encodeURIComponent(part).replace(/\(/g, "%28").replace(/\)/g, "%29")).join("/");
  return "[" + alias + "](/" + absolute + anchor + ")";
}

interface Hit { note: Note; excerpt: string }

export class ReferencePicker extends SuggestModal<Hit> {
  private search?: AbortController;
  private latest: Promise<Hit[]> = Promise.resolve([]);
  private path: string;

  constructor(private plugin: ShortNotes, private insert: (note: Note, path: string) => Promise<void>) {
    super(plugin.app);
    this.path = plugin.path;
    this.limit = 30;
    this.setPlaceholder(ui.findReference);
  }

  getSuggestions(input: string): Promise<Hit[]> {
    this.search?.abort();
    const search = this.search = new AbortController();
    const query = input.trim().toLowerCase();
    this.emptyStateText = ui.loading;
    this.onNoSuggestion();
    this.latest = this.find(query, search.signal).then(hits => {
      if (search.signal.aborted) return this.latest;
      this.emptyStateText = query ? ui.noMatches : ui.noNotes;
      return hits;
    }, error => {
      if (search.signal.aborted) return this.latest;
      this.emptyStateText = ui.readFailed(errorMessage(error));
      return [];
    });
    return this.latest;
  }

  private async find(query: string, signal: AbortSignal) {
    const hits: Hit[] = [];
    for await (const note of this.plugin.storage.notes(this.path, signal, this.inputEl.win)) {
      const text = note.body.replace(/\s+/g, " ").trim();
      const at = text.toLowerCase().indexOf(query);
      if (at < 0) continue;
      const start = Math.max(0, at - 30);
      const end = start + Math.max(95, query.length + 30);
      const excerpt = (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
      hits.push({ note, excerpt: excerpt || note.time || note.id });
      if (hits.length === this.limit) break;
    }
    return hits;
  }

  renderSuggestion(hit: Hit, el: HTMLElement) {
    el.createDiv({ text: hit.excerpt });
    if (hit.note.time) el.createEl("small", { cls: "sn-suggest-path", text: hit.note.time });
  }

  onChooseSuggestion(hit: Hit) {
    void this.insert(hit.note, this.path).catch(error => new Notice(errorMessage(error)));
  }

  onClose() {
    this.search?.abort();
    this.latest = Promise.resolve([]);
    this.plugin.modals.delete(this);
    super.onClose();
  }
}
