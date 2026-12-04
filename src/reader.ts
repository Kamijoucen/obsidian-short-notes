import { initialState, parseRecord, starts, type Note } from "./notes.ts";

// Reuse offsets only for the exact text returned by Vault.cachedRead().
export class NoteReader {
  private snapshot?: { text: string; offsets: number[] };

  async *notes(text: string, signal: AbortSignal, win: Window): AsyncGenerator<Note> {
    if (signal.aborted) return;
    let snapshot = this.snapshot;
    if (!snapshot || snapshot.text !== text) {
      const offsets: number[] = [];
      const state = initialState();
      for (let from = 0; from < text.length;) {
        const newline = text.indexOf("\n", from + 64 * 1024);
        const end = newline < 0 ? text.length : newline + 1;
        for (const offset of starts(text.slice(from, end), state)) offsets.push(from + offset);
        from = end;
        if (from < text.length) {
          await new Promise<void>(resolve => win.setTimeout(resolve, 0));
          if (signal.aborted) return;
        }
      }
      snapshot = { text, offsets };
      this.snapshot = snapshot;
    }
    const { offsets } = snapshot;
    for (let i = offsets.length - 1; i >= 0 && !signal.aborted; i--) {
      const { id, time, body } = parseRecord(text.slice(offsets[i], offsets[i + 1]));
      yield { id, time, body };
    }
  }
}
