import { AbstractInputSuggest, App, TFile, prepareFuzzySearch } from "obsidian";

// Match the link at the caret, including an existing closing pair when editing in place.
function linkAtCaret(input: HTMLDivElement) {
  const selection = input.doc.getSelection();
  if (!selection?.isCollapsed || !input.contains(selection.anchorNode)) return null;
  let node = selection.anchorNode;
  let offset = selection.anchorOffset;
  if (node?.nodeType === Node.ELEMENT_NODE) {
    node = node.childNodes[offset - 1];
    offset = node?.textContent?.length ?? 0;
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const text = node.textContent ?? "";
  const match = /(?:^|[^\\])(?:\\\\)*(\[\[([^\[\]\n\r|#]*))$/.exec(text.slice(0, offset));
  if (!match) return null;
  const suffix = /^[^\[\]\n\r|#]*(#[^\[\]\n\r|]*)?(?:\|([^\[\]\n\r]*))?\]\]/.exec(text.slice(offset));
  const range = input.doc.createRange();
  range.setStart(node, offset - match[1].length);
  range.setEnd(node, offset + (suffix?.[0].length ?? 0));
  return { range, query: match[2], subpath: suffix?.[1], alias: suffix?.[2] };
}

export class NoteSuggest extends AbstractInputSuggest<TFile> {
  private input: HTMLDivElement;
  private sourcePath: () => string;
  private target: ReturnType<typeof linkAtCaret> = null;

  constructor(app: App, input: HTMLDivElement, sourcePath: () => string) {
    super(app, input);
    this.input = input;
    this.sourcePath = sourcePath;
    this.limit = 30;
  }

  protected getSuggestions(): TFile[] {
    this.target = linkAtCaret(this.input);
    if (!this.target) return [];
    const files = this.app.vault.getMarkdownFiles();
    const query = this.target.query.trim();
    if (!query) return files.slice(0, this.limit);
    const match = prepareFuzzySearch(query);
    return files.flatMap(file => {
      const result = match(file.basename) ?? match(file.path);
      return result ? [{ file, score: result.score }] : [];
    }).sort((a, b) => b.score - a.score).slice(0, this.limit).map(hit => hit.file);
  }

  renderSuggestion(file: TFile, el: HTMLElement) {
    el.createDiv({ text: file.basename });
    if (file.parent && !file.parent.isRoot()) {
      el.createEl("small", { text: file.parent.path, cls: "sn-suggest-path" });
    }
  }

  selectSuggestion(file: TFile) {
    const target = this.target;
    if (!target || !this.input.contains(target.range.commonAncestorContainer)) return;
    const link = this.app.fileManager.generateMarkdownLink(file, this.sourcePath(), target.subpath, target.alias);
    this.input.focus();
    const selection = this.input.doc.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(target.range);
    // Insert through the editable control so the replacement participates in native undo.
    this.input.doc.execCommand("insertText", false, link);
    this.close();
  }
}
