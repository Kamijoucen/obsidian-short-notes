import { ui } from "./i18n.ts";
export interface Note {
  id: string;
  time: string;
  body: string;
}

export interface MarkdownState {
  first: boolean;
  frontmatter: boolean;
  fence: string;
}

export function initialState(): MarkdownState {
  return { first: true, frontmatter: false, fence: "" };
}

function fenceLine(line: string, state: MarkdownState): boolean {
  const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (state.fence) {
    if (marker && marker[1][0] === state.fence[0] &&
        marker[1].length >= state.fence.length && !marker[2].trim()) {
      state.fence = "";
    }
    return true;
  }
  if (!marker || (marker[1][0] === "`" && marker[2].includes("`"))) return false;
  state.fence = marker[1];
  return true;
}

// Both readers use the same lexical rules, even at a block boundary.
export function anchor(line: string, state: MarkdownState): boolean {
  if (state.first) {
    state.first = false;
    if (/^\uFEFF?---[ \t]*$/.test(line)) {
      state.frontmatter = true;
      return false;
    }
    line = line.replace(/^\uFEFF/, "");
  }
  if (state.frontmatter) {
    if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) state.frontmatter = false;
    return false;
  }
  return !fenceLine(line, state) && /^# [0-9]+$/.test(line);
}

export function starts(text: string, state = initialState()): number[] {
  const offsets: number[] = [];
  for (let pos = 0; pos < text.length;) {
    const end = text.indexOf("\n", pos);
    const next = end < 0 ? text.length : end + 1;
    if (anchor(text.slice(pos, end < 0 ? next : end).replace(/\r$/, ""), state)) {
      offsets.push(pos + (text.charCodeAt(pos) === 0xfeff ? 1 : 0));
    }
    pos = next;
  }
  return offsets;
}

export function parseRecord(record: string) {
  const firstEnd = record.indexOf("\n");
  const header = record.slice(0, firstEnd < 0 ? undefined : firstEnd).trimEnd();
  let bodyStart = firstEnd < 0 ? record.length : firstEnd + 1;
  let time = "";
  while (record.startsWith("## ", bodyStart)) {
    const end = record.indexOf("\n", bodyStart);
    const value = record.slice(bodyStart + 3, end < 0 ? undefined : end).trimEnd();
    if (!time && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) time = value;
    bodyStart = end < 0 ? record.length : end + 1;
  }
  // Older files may have extra blank lines between records.
  const body = record.slice(bodyStart).replace(/[\r\n]+$/, "");
  return { id: header.slice(2), time, body, bodyStart };
}

export function escapeHeadings(body: string): string {
  const lines = body.split(/(\r?\n)/);
  const state = initialState();
  let quoteDepth = 0;
  let listIndent = 0;
  let paragraph = false;
  for (let i = 0; i < lines.length; i += 2) {
    const raw = lines[i];
    const quote = /^(?: {0,3}>[ \t]?)+/.exec(raw)?.[0] ?? "";
    const depth = quote.split(">").length - 1;
    if (depth !== quoteDepth) {
      // A quoted example inside a top-level fence is literal code.
      if (state.fence && depth > quoteDepth) continue;
      paragraph = false;
      listIndent = 0;
      state.fence = "";
      quoteDepth = depth;
    }
    let prefix = quote.length;
    let line = raw.slice(prefix);
    // Strip the indentation belonging to an enclosing list item before testing its content.
    if (listIndent && line.startsWith(" ".repeat(listIndent))) {
      prefix += listIndent;
      line = raw.slice(prefix);
    } else if (line.trim() && listIndent) {
      listIndent = 0;
      state.fence = "";
      paragraph = false;
    }
    if (fenceLine(line, state)) { paragraph = false; continue; }
    const item = /^ {0,3}(?:[-+*]|\d{1,9}[.)]) {1,4}(?=\S)/.exec(line);
    if (item) {
      listIndent += item[0].length;
      prefix += item[0].length;
      line = raw.slice(prefix);
      paragraph = false;
      if (fenceLine(line, state)) continue;
    }
    if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line) ||
        (paragraph && /^ {0,3}(?:=+|-+)[ \t]*$/.test(line))) {
      lines[i] = raw.slice(0, prefix) + line.replace(/^( *)/, "$1\\");
      paragraph = true;
    } else {
      paragraph = Boolean(line.trim()) && !/^(?: {4}|\t| {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$)/.test(line);
    }
  }
  return lines.join("");
}

const snowflakeEpoch = Date.UTC(2025, 0, 1);

export function snowflakeGenerator(workerId: number) {
  if (!Number.isInteger(workerId) || workerId < 0 || workerId > 1023) throw new RangeError(ui.invalidWorker);
  let lastMs = -1;
  let sequence = 0;
  return (now: number): string => {
    let ms = Math.max(now - snowflakeEpoch, lastMs);
    sequence = ms === lastMs ? sequence + 1 : 0;
    if (sequence === 4096) {
      ms++;
      sequence = 0;
    }
    if (ms < 0 || ms >= 2 ** 41) throw new RangeError(ui.invalidTime);
    lastMs = ms;
    return ((BigInt(ms) << 22n) | (BigInt(workerId) << 12n) | BigInt(sequence)).toString();
  };
}

function storedBody(draft: string, eol: string): string {
  const lines = draft.replace(/\r\n?/g, "\n").split("\n");
  let first = 0;
  let end = lines.length;
  while (first < end && !lines[first].trim()) first++;
  while (end > first && !lines[end - 1].trim()) end--;
  if (first === end) return "";
  return escapeHeadings(lines.slice(first, end).join("\n")).replace(/\n/g, eol) + eol;
}

export function appendRecord(text: string, draft: string, date: Date, nextId: (now: number) => string): string {
  const state = initialState();
  starts(text, state);
  if (state.fence || state.frontmatter) {
    throw new Error(ui.unclosedSource);
  }
  let id = nextId(date.getTime());
  while (text.includes("# " + id)) id = nextId(date.getTime());
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
  const clock = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(":");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const separator = text && !text.endsWith("\n") ? eol : "";
  return separator + "# " + id + eol + "## " + day + " " + clock + eol + storedBody(draft, eol);
}

export interface Change {
  from: number;
  to: number;
  insert: string;
}

function locateRecord(text: string, original: Note, conflict: (reason: string) => string) {
  const offsets = starts(text);
  const matches = offsets.filter(pos => text.slice(pos + 2, pos + 2 + original.id.length) === original.id &&
    !/\d/.test(text[pos + 2 + original.id.length] ?? ""));
  if (matches.length !== 1) throw new Error(conflict(ui.anchorConflict));
  const pos = matches[0];
  const end = offsets[offsets.indexOf(pos) + 1] ?? text.length;
  const record = text.slice(pos, end);
  const current = parseRecord(record);
  if (current.body.replace(/\r\n/g, "\n") !== original.body.replace(/\r\n/g, "\n")) {
    throw new Error(conflict(ui.bodyConflict));
  }
  return { pos, end, record, current };
}

export function deleteChange(text: string, original: Note): Change {
  const { pos, end, current } = locateRecord(text, original, ui.deleteConflict);
  if (current.time !== original.time) throw new Error(ui.deleteConflict(ui.timeChanged));
  return { from: pos, to: end, insert: "" };
}

export function editChange(text: string, original: Note, draft: string): Change {
  const { pos, end, record, current } = locateRecord(text, original, ui.editConflict);
  const eol = record.includes("\r\n") ? "\r\n" : "\n";
  let insert = storedBody(draft, eol);
  if (end < text.length) {
    const state = initialState();
    state.first = false;
    starts(insert, state);
    if (state.fence) throw new Error(ui.unclosedBody);
  }
  const from = pos + current.bodyStart;
  if (from && text[from - 1] !== "\n") insert = eol + insert;
  return { from, to: end, insert };
}
