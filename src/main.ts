import { ui, useLanguage, errorMessage } from "./i18n.ts";
import { getLanguage, ButtonComponent, Modal, Notice, Plugin, PluginSettingTab, Setting, TFile } from "obsidian";
import type { SettingDefinitionRender } from "obsidian";
import { noteInput } from "./input.ts";
import { noteReference, ReferencePicker } from "./references.ts";
import type { Note } from "./notes.ts";
import { DEFAULT_PATH, notePath, Storage } from "./storage.ts";
import { TIMELINE, Timeline } from "./timeline.ts";

class EditModal extends Modal {
  private plugin: ShortNotes;
  private path: string;
  private original: Note;
  private isSaving = () => false;
  private closeSuggestions?: () => void;

  constructor(plugin: ShortNotes, path: string, original: Note) {
    super(plugin.app);
    this.plugin = plugin;
    this.path = path;
    this.original = original;
  }

  onOpen() {
    this.modalEl.addClass("sn-compose");
    this.setTitle(ui.editNote);
    const form = noteInput(this.app, this.contentEl, this.scope, () => this.path, this.original.body, draft => this.plugin.storage.save(this.path, draft, this.original),
      () => this.close(), () => this.plugin.openSource(this.path));
    this.isSaving = form.isSaving;
    this.closeSuggestions = form.closeSuggestions;
    form.input.focus();
  }

  close() { if (!this.isSaving()) super.close(); }
  onClose() {
    this.closeSuggestions?.();
    this.plugin.modals.delete(this);
    this.contentEl.empty();
  }
}

type DisplayOrder = "ascending" | "descending";

class Settings extends PluginSettingTab {
  private plugin: ShortNotes;
  constructor(plugin: ShortNotes) {
    super(plugin.app, plugin);
    this.plugin = plugin;
  }
  getSettingDefinitions() {
    return [
      { name: ui.storageFile, desc: ui.storageDescription, render: (row: Setting) => this.storageControl(row) },
      { name: ui.displayOrder, desc: ui.orderDescription, render: (row: Setting) => this.orderControl(row) },
    ] satisfies SettingDefinitionRender[];
  }

  // Obsidian versions before 1.13 call display() directly.
  display() {
    this.containerEl.empty();
    for (const def of this.getSettingDefinitions()) {
      const row = new Setting(this.containerEl).setName(def.name).setDesc(def.desc);
      def.render(row);
    }
  }

  private storageControl(row: Setting) {
    let draft = this.plugin.path;
    row.addText(text => text.setValue(draft).onChange(value => { draft = value; }));
    row.addButton(button => button.setButtonText(ui.apply).onClick(async () => {
      try {
        await this.plugin.updateSettings({ path: notePath(draft) });
        new Notice(ui.storageUpdated);
      } catch (error) { new Notice(errorMessage(error)); }
    }));
  }

  private orderControl(row: Setting) {
    row.addDropdown(select => select
      .addOption("ascending", ui.ascending)
      .addOption("descending", ui.descending)
      .setValue(this.plugin.order)
      .onChange(async value => {
        try {
          await this.plugin.updateSettings({ order: value === "descending" ? "descending" : "ascending" });
        } catch (error) {
          select.setValue(this.plugin.order);
          new Notice(errorMessage(error));
        }
      }));
  }
}

export default class ShortNotes extends Plugin {
  storage!: Storage;
  path = DEFAULT_PATH;
  order: DisplayOrder = "ascending";
  private settingsWrite = Promise.resolve();
  modals = new Set<Modal>();

  async onload() {
    useLanguage(getLanguage());
    const settings: unknown = await this.loadData();
    if (settings && typeof settings === "object") {
      if ("order" in settings && settings.order === "descending") this.order = "descending";
      if ("path" in settings && typeof settings.path === "string" && settings.path) this.path = notePath(settings.path);
    }
    this.storage = new Storage(this.app);
    this.registerView(TIMELINE, leaf => new Timeline(leaf, this));
    this.addRibbonIcon("notebook-pen", "Short Notes", () => this.openTimeline());
    this.addCommand({ id: "open-timeline", name: ui.openTimeline, callback: () => this.openTimeline() });
    this.addCommand({ id: "quick-note", name: ui.writeNote, callback: () => this.openTimeline() });
    this.addCommand({
      id: "insert-note-reference", name: ui.insertReference,
      editorCallback: (editor, ctx) => {
        const destination = ctx.file;
        if (!destination) return;
        const picker = new ReferencePicker(this, async (note, path) => {
          const link = await noteReference(this.app, path, note, destination.path);
          if (ctx.file !== destination || this.app.workspace.activeEditor?.editor !== editor) {
            throw new Error(ui.editorChanged);
          }
          editor.replaceSelection(link);
          editor.focus();
        });
        this.modals.add(picker);
        picker.open();
      },
    });
    this.addSettingTab(new Settings(this));
  }

  updateSettings(change: { path?: string; order?: DisplayOrder }) {
    const write = this.settingsWrite.then(async () => {
      const settings = { path: this.path, order: this.order, ...change };
      await this.saveData(settings);
      this.path = settings.path;
      this.order = settings.order;
      for (const leaf of this.app.workspace.getLeavesOfType(TIMELINE)) {
        if (leaf.view instanceof Timeline) leaf.view.refresh(false);
      }
    });
    this.settingsWrite = write.catch(() => {});
    return write;
  }

  async openTimeline() {
    const workspace = this.app.workspace;
    let [leaf] = workspace.getLeavesOfType(TIMELINE);
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: TIMELINE, active: true });
    }
    await workspace.revealLeaf(leaf);
    if (leaf.view instanceof Timeline) leaf.view.focusInput();
  }

  edit(original: Note, path: string) {
    const modal = new EditModal(this, path, original);
    this.modals.add(modal);
    modal.open();
  }

  confirmDelete(note: Note, path: string) {
    const modal = new Modal(this.app);
    modal.setTitle(ui.deleteNote);
    if (note.time) modal.contentEl.createEl("time", { text: note.time });
    const preview = note.body.trim();
    modal.contentEl.createEl("p", { text: preview.length > 120 ? preview.slice(0, 120) + "…" : preview });
    const actions = modal.contentEl.createDiv({ cls: "sn-actions" });
    const cancel = new ButtonComponent(actions).setButtonText(ui.cancel).onClick(() => modal.close());
    const remove = new ButtonComponent(actions).setButtonText(ui.remove).onClick(async () => {
      remove.setDisabled(true);
      try {
        await this.storage.remove(path, note);
        modal.close();
      } catch (error) {
        new Notice(ui.deleteFailed(errorMessage(error)));
        modal.close();
      }
    });
    if (typeof remove.setDestructive === "function") remove.setDestructive();
    else remove.buttonEl.addClass("mod-warning");
    modal.onClose = () => { this.modals.delete(modal); };
    this.modals.add(modal);
    modal.open();
    cancel.buttonEl.focus();
  }

  async openSource(path: string) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) { new Notice(ui.sourceMissing); return; }
    await this.app.workspace.getLeaf("tab").openFile(file);
  }

  onunload() { for (const modal of this.modals) modal.close(); }
}
