import test from "node:test";
import assert from "node:assert/strict";
import { starts, deleteChange, editChange, parseRecord, appendRecord, snowflakeGenerator, escapeHeadings } from "../src/notes.ts";
import { readReverse } from "../src/reader.ts";

function parse(text) {
  const offsets = starts(text);
  return offsets.map((pos, i) => {
    const { id, time, body } = parseRecord(text.slice(pos, offsets[i + 1]));
    return { id, time, body };
  });
}

const fixture = [
  "---", "title: 测试", "# 555", "---", "说明", "# 12", "## 2026-12-01 13:25:00",
  "## 手工元数据", "中文😀", "````md", "# 777", "```", "# 888", "````",
  "# 123", "## 2026-12-01 13:25:00", "~~~js", "# 999", "~~~", "最后一行",
].join("\r\n");

function memory(text) {
  const buf = Buffer.from(text);
  return { size: buf.length, bytes: 0, async read(from, to) {
    this.bytes += to - from;
    return buf.subarray(from, to);
  } };
}

test("reverse reading matches forward parsing across UTF-8, CRLF, headers and fences", async () => {
  assert.deepEqual(parse(fixture).map(n => n.id), ["12", "123"]);
  for (const text of [fixture, fixture + "\n~~~\n# 42", fixture + "\n# 999",
    "---\n# 101", "\uFEFF# 55\n## unknown\nend", "p".repeat(1024) + "\n" + fixture]) {
    const expected = parse(text).reverse();
    for (let block = 1; block < 65; block++) {
      const source = memory(text);
      const cache = {};
      for (let run = 0; run < 2; run++) {
        const actual = [];
        for await (const note of readReverse(source, cache, new AbortController().signal, block)) actual.push(note);
        assert.deepEqual(actual, expected);
      }
    }
  }
});

test("warm first note reads only tail blocks; cancellation stops further reads", async () => {
  const source = memory(fixture.repeat(200) + "\n# 33\n## 2026-12-01 13:25:00\n尾");
  const cache = {};
  const controller = new AbortController();
  let iterator = readReverse(source, cache, controller.signal, 128);
  assert.equal((await iterator.next()).value.id, "33");
  await iterator.return();
  source.bytes = 0;
  iterator = readReverse(source, cache, controller.signal, 128);
  assert.equal((await iterator.next()).value.id, "33");
  assert.ok(source.bytes <= 256);
  controller.abort();
  await assert.rejects(iterator.next(), { name: "AbortError" });
});

test("move and metadata changes are preserved; missing, duplicate and edited targets conflict", () => {
  const [note] = parse(fixture);
  const pos = starts(fixture);
  const moved = fixture.slice(0, pos[0]) + fixture.slice(pos[1]) + "\r\n" +
    fixture.slice(pos[0], pos[1]).replace("## 手工元数据", "## 已改元数据");
  const change = editChange(moved, note, "新的😀\n## 标题");
  const updated = moved.slice(0, change.from) + change.insert + moved.slice(change.to);
  assert.ok(updated.includes("## 已改元数据\r\n新的😀\r\n\\## 标题"));
  assert.deepEqual(parse(updated).map(n => n.id), ["123", "12"]);
  for (const bad of [moved.replace("# 12\r", "# 1\r"), moved + "\n# 12\n", moved.replace("中文😀", "新正文")]) {
    assert.throws(() => editChange(bad, note, "draft"), /Edit conflict/);
  }
  const empty = "# 1\n## 2026-12-01 13:25:00\n# 2\nbody";
  const patch = editChange(empty, parse(empty)[0], "now");
  assert.deepEqual(parse(empty.slice(0, patch.from) + patch.insert + empty.slice(patch.to)).map(n => n.body), ["now", "body"]);
});

test("escape actual headings, preserve ordinary Markdown, and save repeatedly", () => {
  const draft = ["# 123", "## 元数据", "C# #读书", "", "---", "正文", "---", "", "```md", "# 88", "~~~", "```", "    # 源码", "\\## 已转义"].join("\n");
  const body = escapeHeadings(draft);
  assert.equal(body, draft.replace("# 123", "\\# 123").replace("## 元数据", "\\## 元数据").replace("正文\n---", "正文\n\\---"));
  assert.equal(escapeHeadings(body), body);
  assert.equal(parse(appendRecord("", draft, new Date(), snowflakeGenerator(0))).length, 1);
});

test("64-bit Snowflake layout, clock rollback and sequence rollover", () => {
  const nextId = snowflakeGenerator(759);
  const epoch = Date.UTC(2025, 0, 1);
  const ids = Array.from({ length: 5000 }, (_, i) => BigInt(nextId(epoch + (i < 1000 ? 42 : 41))));
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids[0] >> 22n, 42n);
  assert.equal((ids[0] >> 12n) & 1023n, 759n);
  assert.equal(ids[4095] & 4095n, 4095n);
  assert.equal(ids[4096] >> 22n, 43n);
  assert.equal(ids[4096] & 4095n, 0n);
  assert.ok(BigInt(nextId(Date.now())) < (1n << 63n));
  assert.throws(() => nextId(epoch + 2 ** 41), RangeError);
});

test("compact append and edit preserve internal Markdown, indentation, CRLF and legacy anchors", () => {
  const date = new Date(2026, 11, 4, 12, 0, 0);
  const makeId = () => snowflakeGenerator(17);
  const first = appendRecord("", "一", date, makeId());
  const next = appendRecord(first, " \r\n\n    代码\n\n段落  \n \t\n", date, makeId());
  const [a,b] = parse(first + next);
  assert.notEqual(a.id, b.id);
  assert.match(b.id, /^\d{1,19}$/);
  assert.equal((first + next).includes("一\n# " + b.id), true);
  assert.equal(b.body, "    代码\n\n段落  ");
  assert.ok(next.endsWith("段落  \n"));
  const old = "# 582950964094691714550532382240216635858479253\r\n## 2026-12-01 00:00:00\r\n## 来源\r\n";
  const text = old + "\r\n旧正文\r\n \t\r\n\r\n" + first;
  const patch = editChange(text, parse(text)[0], "\n  \n新正文\n\n第二段\n\n");
  assert.equal(text.slice(0, patch.from) + patch.insert + text.slice(patch.to), old + "新正文\r\n\r\n第二段\r\n" + first);
  const prefix = old + "原文";
  assert.match(appendRecord(prefix, "下一条", date, makeId()), /^\r\n# \d+\r\n## .*\r\n下一条\r\n$/);
});

test("nested headings render literally while quoted fences and list code keep their Markdown", () => {
  const text = ["> ## 引用", "> 小标题", "> ===", "", "- ### 列表", "  ```md", "  # example", "  ```", "", "```", "> # code", "```"].join("\r\n");
  const expected = text.replace("## 引用", "\\## 引用").replace("===", "\\===").replace("### 列表", "\\### 列表");
  assert.equal(escapeHeadings(text), expected);
  assert.equal(escapeHeadings(expected), expected);
});


test("delete a whole record by ID, preserving the surrounding source byte for byte", () => {
  const preamble = "\uFEFF---\r\ntitle: 测试\r\n---\r\n说明\r\n";
  const time = "## 2026-12-04 12:00:00\r\n";
  const a = "# 12\r\n" + time + "## 来源\r\n中文😀\r\n";
  const b = "# 123\r\n" + time + "~~~md\r\n# 12\r\n~~~";
  const note = parse(preamble + a + b)[0];
  const remove = (text) => {
    const { from, to, insert } = deleteChange(text, note);
    return text.slice(0, from) + insert + text.slice(to);
  };
  assert.equal(remove(preamble + a + b), preamble + b);
  assert.equal(remove(preamble + b + "\r\n" + a), preamble + b + "\r\n");
  assert.equal(remove(preamble + a), preamble);
  assert.equal(remove(a.trimEnd()), "");
  for (const bad of [b, a + a, a.replace("中文", "已改"), a.replace("12:00", "12:01")]) {
    assert.throws(() => remove(bad), /Delete conflict/);
  }
});
