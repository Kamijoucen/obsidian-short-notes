import { ui, errorMessage } from "./i18n.ts";
import { App, ButtonComponent, Scope } from "obsidian";
import { NoteSuggest } from "./note-suggest.ts";

export function noteInput(app: App, container: HTMLElement, scope: Scope, sourcePath: () => string, initial: string, submit: (draft: string) => Promise<void>,
  success?: () => void, openSource?: () => Promise<void>) {
  const input = container.createDiv({ cls: "sn-draft", attr: {
    contenteditable: "plaintext-only", role: "textbox", "aria-multiline": "true", "aria-label": ui.body,
    "data-placeholder": ui.placeholder,
  } });
  input.textContent = initial;
  const suggest = new NoteSuggest(app, input, sourcePath);
  const actions = openSource ? container.createDiv({ cls: "sn-actions" }) : container;
  const message = actions.createDiv({ cls: "sn-error", attr: { role: "alert" } });
  const source = openSource && new ButtonComponent(actions).setButtonText(ui.checkSource).onClick(async () => {
    try { await openSource(); }
    catch (error) { message.setText(errorMessage(error)); }
  });
  if (source) source.buttonEl.hidden = true;
  const button = new ButtonComponent(actions).setButtonText(ui.save).setCta()
    .setTooltip(ui.saveShortcut);
  let saving = false;
  const changed = () => { button.setDisabled(saving || !input.innerText.trim()); };
  input.addEventListener("input", changed);
  changed();

  const save = async () => {
    const draft = input.innerText;
    if (saving || !draft.trim()) return;
    saving = true;
    changed();
    message.empty();
    if (openSource) input.contentEditable = "false";
    try {
      await submit(draft);
      // The inline composer remains writable during I/O. Keep any later keystrokes.
      if (input.innerText === draft) input.textContent = "";
      saving = false;
      success?.();
    } catch (error) {
      message.setText(ui.saveFailed(errorMessage(error)));
      if (source) source.buttonEl.hidden = false;
    } finally {
      input.contentEditable = "plaintext-only";
      saving = false;
      changed();
    }
  };
  button.onClick(() => { input.focus(); void save(); });
  // Some IMEs finish composition before dispatching the confirming Enter.
  let finishingComposition = false;
  input.addEventListener("compositionend", () => {
    finishingComposition = true;
    input.win.setTimeout(() => { finishingComposition = false; }, 0);
  });
  const isDraftKey = (event: KeyboardEvent) =>
    event.target === input && !event.isComposing && !finishingComposition;
  scope.register([], "Enter", event => {
    if (!isDraftKey(event)) return;
    if (!event.repeat) void save();
    return false;
  });
  const newLine = (event: KeyboardEvent) => {
    if (!isDraftKey(event)) return;
    input.doc.execCommand("insertLineBreak");
    return false;
  };
  scope.register(["Ctrl"], "Enter", newLine);
  suggest.scope.register(["Ctrl"], "Enter", newLine);
  return { input, isSaving: () => saving, closeSuggestions: () => suggest.close() };
}
