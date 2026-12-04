import { ui, errorMessage } from "./i18n.ts";
import { ButtonComponent, Component, ItemView, Keymap, MarkdownRenderer, Menu, Notice, Platform, Scope, SearchComponent, setIcon, WorkspaceLeaf } from "obsidian";
import type ShortNotes from "./main.ts";
import { noteInput } from "./input.ts";
import type { Note } from "./notes.ts";
import { noteReference } from "./references.ts";

export const TIMELINE = "short-notes-timeline";
interface Row { note: Note; el: HTMLElement; owner: Component }

export class Timeline extends ItemView {
  private plugin: ShortNotes;
  private input!: HTMLDivElement;
  private list!: HTMLElement;
  private scroller!: HTMLElement;
  private status!: HTMLElement;
  private keyword = "";
  private fromDate = "";
  private toDate = "";
  private rows: Row[] = [];
  private recycle = new Map<string, Row>();
  private generation?: AbortController;
  private iterator?: AsyncGenerator<Note>;
  private busy = false;
  private restoreDistance = 0;
  private readingAnchor?: { id: string; top: number };
  private filePath = "";
  private resize?: ResizeObserver;

  constructor(leaf: WorkspaceLeaf, plugin: ShortNotes) {
    super(leaf);
    this.plugin = plugin;
    this.scope = new Scope(this.app.scope);
  }

  getViewType() { return TIMELINE; }
  getDisplayText() { return "Short Notes"; }
  getIcon() { return "notebook-pen"; }

  async onOpen() {
    this.contentEl.addClass("short-notes");
    const tools = this.contentEl.createDiv({ cls: "sn-tools" });
    const search = new SearchComponent(tools).setPlaceholder(ui.search + "…");
    search.inputEl.setAttribute("aria-label", ui.search);
    search.onChange(value => { this.keyword = value.trim().toLowerCase(); this.refresh(false); });
    this.addDateFilter(tools);
    this.scroller = this.contentEl.createDiv({ cls: "sn-scroll" });
    this.list = this.scroller.createDiv({ cls: "sn-list" });
    this.status = this.scroller.createDiv({ cls: "sn-status", attr: { role: "status" } });
    const footer = this.contentEl.createDiv({ cls: "sn-footer" });
    const composer = footer.createDiv({ cls: "sn-inline" });
    const form = noteInput(this.app, composer, this.scope!, () => this.plugin.path, "", draft => this.plugin.storage.save(this.plugin.path, draft));
    this.input = form.input;
    this.register(form.closeSuggestions);
    this.registerDomEvent(this.scroller, "scroll", () => void this.fill());
    this.registerDomEvent(this.list, "click", event => {
      const link = (event.target as Element)?.closest?.<HTMLElement>("a.internal-link");
      const target = link?.getAttribute("data-href");
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      void this.app.workspace.openLinkText(target, this.filePath, Keymap.isModEvent(event));
    });
    this.resize = new ResizeObserver(() => void this.fill());
    this.resize.observe(this.scroller);
    const changed = (file: { path: string }, old?: string) => {
      if (file.path === this.filePath || old === this.filePath) this.refresh(true);
    };
    this.registerEvent(this.app.vault.on("create", changed));
    this.registerEvent(this.app.vault.on("modify", changed));
    this.registerEvent(this.app.vault.on("delete", changed));
    this.registerEvent(this.app.vault.on("rename", changed));
    this.registerEvent(this.app.workspace.on("active-leaf-change", leaf => {
      if (leaf === this.leaf && !this.contentEl.contains(this.contentEl.doc.activeElement)) this.focusInput();
    }));
    this.refresh(false);
    if (this.app.workspace.getActiveViewOfType(Timeline) === this) this.focusInput();
  }

  private addDateFilter(tools: HTMLElement) {
    const filter = tools.createEl("details", { cls: "sn-date-filter" });
    const toggle = filter.createEl("summary");
    setIcon(toggle.createSpan(), "calendar-days");
    const caption = toggle.createSpan({ text: ui.dateRange });
    const panel = filter.createDiv({ cls: "sn-date-panel" });
    const dateField = (name: string) => {
      const label = panel.createEl("label");
      label.createSpan({ text: name });
      return label.createEl("input", { type: "date" });
    };
    const from = dateField(ui.startDate);
    const to = dateField(ui.endDate);
    const clear = new ButtonComponent(panel).setButtonText(ui.clearDates).setDisabled(true);
    const update = () => {
      this.fromDate = from.value;
      this.toDate = to.value;
      to.min = from.value;
      from.max = to.value;
      let text = ui.dateRange;
      if (from.value && to.value) text = from.value === to.value ? from.value : ui.rangeBetween(from.value, to.value);
      else if (from.value) text = ui.rangeFrom(from.value);
      else if (to.value) text = ui.rangeUntil(to.value);
      caption.setText(text);
      toggle.setAttribute("aria-label", text === ui.dateRange ? text : ui.rangeLabel(text));
      clear.setDisabled(!from.value && !to.value);
      this.refresh(false);
    };
    from.onchange = to.onchange = update;
    clear.onClick(() => {
      from.value = to.value = "";
      update();
      filter.open = false;
      toggle.focus();
    });
    this.registerDomEvent(tools.doc, "pointerdown", event => {
      if (filter.open && !event.composedPath().includes(filter)) filter.open = false;
    });
    filter.onkeydown = event => {
      if (event.key === "Escape" && filter.open) {
        event.stopPropagation();
        filter.open = false;
        toggle.focus();
      }
    };
  }

  focusInput() { this.input?.focus({ preventScroll: true }); }

  private stop() {
    this.generation?.abort();
    void this.iterator?.return(undefined).catch(() => {});
    this.iterator = undefined;
    this.busy = false;
  }

  private discard() {
    for (const row of this.recycle.values()) this.removeChild(row.owner);
    this.recycle.clear();
  }

  refresh(keepPosition: boolean) {
    if (!this.list) return;
    this.stop();
    this.discard();
    const sameFile = this.filePath === this.plugin.path;
    const distance = Math.abs(this.scroller.scrollTop);
    if (keepPosition && sameFile) {
      this.restoreDistance = Math.max(this.restoreDistance, distance);
      if (!this.readingAnchor && distance > 1) {
        const bounds = this.scroller.getBoundingClientRect();
        const visible = this.rows.find(({ el }) => {
          const rect = el.getBoundingClientRect();
          return rect.bottom > bounds.top && rect.top < bounds.bottom;
        });
        if (visible) this.readingAnchor = { id: visible.note.id, top: visible.el.getBoundingClientRect().top - bounds.top };
      }
    } else {
      this.restoreDistance = 0;
      this.readingAnchor = undefined;
    }
    this.scroller.toggleClass("sn-ascending", this.plugin.order === "ascending");
    for (const row of this.rows) {
      if (sameFile && !this.recycle.has(row.note.id)) this.recycle.set(row.note.id, row);
      else this.removeChild(row.owner);
    }
    this.rows = [];
    this.list.empty();
    this.scroller.scrollTop = 0;
    this.filePath = this.plugin.path;
    if (this.fromDate && this.toDate && this.fromDate > this.toDate) {
      this.discard();
      this.status.setText(ui.invalidRange);
      return;
    }
    this.generation = new AbortController();
    this.iterator = this.plugin.storage.notes(this.filePath, this.generation.signal, this.contentEl.win);
    this.status.setText(ui.loading);
    void this.fill();
  }

  private async fill() {
    const iterator = this.iterator;
    const signal = this.generation?.signal;
    if (this.busy || !iterator || !signal || signal.aborted || !this.scroller.clientHeight) return;
    this.busy = true;
    try {
      let checked = 0;
      while (!signal.aborted && (!this.rows.length || this.list.offsetHeight <
        Math.max(this.restoreDistance, Math.abs(this.scroller.scrollTop)) + this.scroller.clientHeight + 32)) {
        const result = await iterator.next();
        if (signal.aborted) return;
        if (result.done) {
          this.iterator = undefined;
          this.status.setText(this.rows.length ? "" : this.keyword || this.fromDate || this.toDate ? ui.noMatches : ui.noNotes);
          break;
        }
        const note = result.value;
        const day = note.time.slice(0, 10);
        if ((!this.fromDate || day >= this.fromDate) &&
            (!this.toDate || (day !== "" && day <= this.toDate)) &&
            (!this.keyword || note.body.toLowerCase().includes(this.keyword))) {
          const el = await this.renderNote(note);
          if (signal.aborted) return;
          if (this.readingAnchor?.id === note.id) {
            const offset = el.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top;
            this.restoreDistance = Math.abs(this.scroller.scrollTop + offset - this.readingAnchor.top);
            this.readingAnchor = undefined;
          }
          this.status.setText(this.keyword || this.fromDate || this.toDate ? ui.searching : "");
          if (this.rows.length === 1 || this.rows.length % 6 === 0) {
            await new Promise(resolve => this.contentEl.win.setTimeout(resolve, 0));
          }
        } else if (++checked % 128 === 0) {
          await new Promise(resolve => this.contentEl.win.setTimeout(resolve, 0));
        }
      }
      if (!signal.aborted) {
        this.readingAnchor = undefined;
        if (this.restoreDistance) {
          this.scroller.scrollTop = this.plugin.order === "ascending" ? -this.restoreDistance : this.restoreDistance;
          this.restoreDistance = 0;
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        this.status.setText(ui.readFailed(errorMessage(error)));
        this.iterator = undefined;
        await iterator.return(undefined);
      }
    } finally {
      if (!signal.aborted) {
        this.busy = false;
        this.discard();
        if (this.rows.length && this.iterator) this.status.setText("");
      }
    }
  }

  private placeRow(el: HTMLElement) {
    if (this.plugin.order === "ascending") this.list.prepend(el);
    else this.list.append(el);
  }

  private async renderNote(note: Note) {
    const cached = this.recycle.get(note.id);
    if (cached) {
      this.recycle.delete(note.id);
      if (cached.note.time === note.time && cached.note.body === note.body) {
        this.placeRow(cached.el);
        this.rows.push(cached);
        return cached.el;
      }
      this.removeChild(cached.owner);
    }
    const el = this.list.createEl("article", { cls: "sn-note" });
    this.placeRow(el);
    const header = el.createDiv({ cls: "sn-header" });
    header.createEl("time", { text: note.time });
    const path = this.filePath;
    const actions = header.createDiv({ cls: "sn-note-actions" });
    const copyReference = async () => {
      try {
        const link = await noteReference(this.app, path, note);
        await el.win.navigator.clipboard.writeText(link);
        new Notice(ui.referenceCopied);
      } catch (error) { new Notice(ui.copyFailed(errorMessage(error))); }
    };
    if (Platform.isMobile) {
      new ButtonComponent(actions).setIcon("link").setTooltip(ui.copyReference).onClick(copyReference);
    }
    new ButtonComponent(actions).setIcon("pencil").setTooltip(ui.edit).onClick(() => this.plugin.edit(note, path));
    new ButtonComponent(actions).setIcon("trash-2").setTooltip(ui.remove).onClick(() => this.plugin.confirmDelete(note, path));
    const body = el.createDiv({ cls: "sn-body markdown-rendered" });
    const owner = this.addChild(new Component());
    owner.registerDomEvent(el, "contextmenu", event => {
      const selection = el.doc.getSelection();
      if ((event.target as Element).closest("a, button, input") ||
          (selection && !selection.isCollapsed && selection.containsNode(el, true))) return;
      event.preventDefault();
      event.stopPropagation();
      new Menu().addItem(item => item.setTitle(ui.copyReference).setIcon("link").onClick(copyReference)).showAtMouseEvent(event);
    });
    this.rows.push({ note, el, owner });
    await MarkdownRenderer.render(this.app, note.body, body, path, owner);
    return el;
  }

  async onClose() {
    this.stop();
    this.resize?.disconnect();
    this.discard();
    for (const row of this.rows) this.removeChild(row.owner);
    this.rows = [];
    this.contentEl.empty();
  }
}
