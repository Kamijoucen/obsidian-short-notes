import { anchor, initialState, parseRecord, starts } from "./notes.ts";
import type { MarkdownState, Note } from "./notes.ts";

export const BLOCK = 64 * 1024;

export interface RangeSource {
  size: number;
  read(from: number, to: number): Promise<Buffer>;
}

export interface Checkpoint {
  offset: number;
  state: MarkdownState;
}

// One trusted parser state per block, in memory only. A checkpoint always starts a line.
async function buildCheckpoints(source: RangeSource, tailStart: number, block: number, signal: AbortSignal) {
  const state = initialState();
  const points: Checkpoint[] = [{ offset: 0, state: { ...state } }];
  let partial: Buffer[] = [];
  for (let from = 0; from < tailStart; from += block) {
    signal.throwIfAborted();
    const bytes = await source.read(from, from + block);
    let pos = 0;
    for (let lf = bytes.indexOf(10); lf >= 0; lf = bytes.indexOf(10, pos)) {
      let line = bytes.subarray(pos, lf);
      if (partial.length) {
        partial.push(line);
        line = Buffer.concat(partial);
        partial = [];
      }
      anchor(line.toString("utf8").replace(/\r$/, ""), state);
      pos = lf + 1;
    }
    if (pos) points.push({ offset: from + pos, state: { ...state } });
    if (pos < bytes.length) partial.push(bytes.subarray(pos));
  }
  return points;
}

export async function* readReverse(source: RangeSource, cache: { points?: Checkpoint[] },
  signal: AbortSignal, block = BLOCK): AsyncGenerator<Note> {
  if (!source.size) return;
  const tail = Math.floor((source.size - 1) / block) * block;
  signal.throwIfAborted();
  const last = await source.read(tail, source.size);
  const points = cache.points ?? await buildCheckpoints(source, tail, block, signal);
  signal.throwIfAborted();
  cache.points = points;
  let end = source.size;
  let remainder: string[] = [];
  for (let i = points.length - 1; i >= 0; i--) {
    const { offset, state } = points[i];
    const chunks: Buffer[] = [];
    for (let pos = offset; pos < end;) {
      signal.throwIfAborted();
      if (pos >= tail) {
        chunks.push(last.subarray(pos - tail, end - tail));
        break;
      }
      const stop = Math.min(pos + block, tail, end);
      chunks.push(await source.read(pos, stop));
      pos = stop;
    }
    const text = Buffer.concat(chunks).toString("utf8");
    const offsets = starts(text, { ...state });
    let right = text.length;
    for (let j = offsets.length - 1; j >= 0; j--) {
      signal.throwIfAborted();
      remainder.push(text.slice(offsets[j], right));
      const { id, time, body } = parseRecord(remainder.reverse().join(""));
      remainder = [];
      yield { id, time, body };
      right = offsets[j];
    }
    if (right) remainder.push(text.slice(0, right));
    end = offset;
  }
}
