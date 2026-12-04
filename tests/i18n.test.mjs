import test from "node:test";
import assert from "node:assert/strict";
import { ui, useLanguage } from "../src/i18n.ts";
import { appendRecord, editChange } from "../src/notes.ts";

test("select the host language, including regional codes and the English fallback", () => {
  for (const locale of ["zh", "zh-CN", "zh-TW", "ZH_Hans"]) {
    useLanguage(locale);
    assert.equal(ui.save, "保存");
    assert.equal(ui.rangeFrom("2026-12-01"), "2026-12-01 起");
  }
  for (const locale of ["en", "en-GB", "ja", ""]) {
    useLanguage(locale);
    assert.equal(ui.save, "Save");
    assert.equal(ui.rangeUntil("2026-12-04"), "Through 2026-12-04");
  }
});

test("changing the language translates conflicts and preserves stored Markdown", () => {
  const draft = "你好, world! [[中文笔记]]";
  const date = new Date(2026, 11, 4, 12, 30);
  const record = () => appendRecord("", draft, date, () => "123");
  useLanguage("zh");
  const chineseRecord = record();
  const original = { id: "123", time: "2026-12-04 12:30:00", body: draft };
  assert.throws(() => editChange("", original, draft), /编辑冲突/);
  useLanguage("en");
  assert.throws(() => editChange("", original, draft), /Edit conflict/);
  assert.equal(record(), chineseRecord);
});
