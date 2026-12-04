# Short Notes

English | [简体中文](./README.zh-CN.md)

Short Notes is an Obsidian plugin for desktop, iOS, and Android inspired by [flomo](https://flomoapp.com/). Capture a question from a book or an idea from a conversation directly in the timeline. When writing about the topic later, find the entry by keyword or date and link to it from the relevant passage.

**Minimal by design.** Short Notes uses Obsidian’s native UI components and keeps all entries in one plain Markdown file. It requires no database such as SQLite and has no third-party runtime dependencies. Entries can still be read, edited, and linked to with the plugin disabled.

## Features

- **Capture.** The input field stays at the bottom of the timeline while browsing. Press **Enter** to save an entry or **Ctrl+Enter** to insert a line break.
- **Search and edit.** Search entry text, filter by creation date, or combine both criteria. Entries can be edited or deleted directly from the results.
- **Link to other notes.** Type `[[` to select a note from the vault. For example, a reading note can link to an existing `[[Reading list]]`.
- **Reference an entry.** Run **Insert short note reference** in the Markdown editor to search entries by text. Each result includes an excerpt and its creation time. To copy a reference from the timeline, right-click the entry and select **Copy reference to this note** on desktop, or tap its link icon on mobile.

Link suggestions use Markdown file names and paths in the current vault. Choosing **Copy reference to this note** writes the generated link to the clipboard. The plugin never reads clipboard contents.

## Note file

New entries are appended to `Short Notes.md` in the vault by default. The timeline follows the order of entries in the file. Both the storage path and the display order can be changed in settings.

Each entry has a stable ID heading. Existing links remain valid when editing an entry or moving it within the same file, provided its ID heading is preserved.
