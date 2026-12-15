// The permission rules the CLI runs with (dontAsk refuses everything else): file tools only
// in the expert's own folders, its MCP servers, the web tools it was given.
// Usage: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { permissionRules } from "./claude-cli.ts";

test("permission rules", async (t) => {
  await t.test("memory is readable and editable, attachments only readable", () => {
    assert.deepEqual(
      permissionRules({
        tools: ["Read", "Edit", "Write", "WebFetch", "WebSearch"],
        readDirs: ["/data/chats/organizer/c1.attachments"],
        editDirs: ["/data/memory/organizer"],
        mcpServers: ["mail", "tasks", "db"],
      }),
      [
        "Read(//data/chats/organizer/c1.attachments/**)",
        "Read(//data/memory/organizer/**)",
        "Edit(//data/memory/organizer/**)",
        "WebFetch",
        "WebSearch",
        "mcp__mail",
        "mcp__tasks",
        "mcp__db",
      ],
    );
  });

  await t.test("no file tools, no file rules", () => {
    assert.deepEqual(
      permissionRules({ tools: ["WebFetch", "WebSearch"], readDirs: [], editDirs: ["/data/memory/x"], mcpServers: [] }),
      ["WebFetch", "WebSearch"],
    );
  });

  await t.test("relative folders are made absolute", () => {
    const [rule] = permissionRules({ tools: ["Read"], readDirs: ["memory/x"], editDirs: [], mcpServers: [] });
    assert.match(rule, /^Read\(\/\/.+\/memory\/x\/\*\*\)$/);
  });

  await t.test("a folder that would break a rule gets no access", () => {
    const rules = permissionRules({
      tools: ["Read", "Edit"],
      readDirs: ["/data/a,b", "/data/with space"],
      editDirs: ["/data/x)y"],
      mcpServers: [],
    });
    assert.deepEqual(rules, []);
  });
});
