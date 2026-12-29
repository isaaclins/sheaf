// @vitest-environment jsdom
// Runs the real app on a real temp folder, with only Tauri's file calls swapped for Node's.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const disk = { root: "", backwards: false };
// Each test loads the app anew with its own folder, so a late write of one test can't reach the next.
const tauriFs = (root: string) => async () => {
  const fs = await import("node:fs/promises");
  const at = (p: string) => `${root}/${p}`;
  return {
    mkdir: (p: string) => fs.mkdir(at(p), { recursive: true }),
    readDir: async (p: string) => {
      const names = (await fs.readdir(at(p))).sort();
      return (disk.backwards ? names.reverse() : names).map((name) => ({ name }));
    },
    readTextFile: (p: string) => fs.readFile(at(p), "utf8"),
    writeTextFile: (p: string, s: string) => fs.writeFile(at(p), s),
    writeFile: (p: string, b: Uint8Array) => fs.writeFile(at(p), b),
    rename: (a: string, b: string) => fs.rename(at(a), at(b)),
    remove: (p: string) => fs.rm(at(p)),
  };
};

const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const pad = (n: number) => String(n).padStart(2, "0");
const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const file = (name: string) => join(disk.root, "Sheaf", name);
const note = (id: string, text: string, type = "paragraph") =>
  JSON.stringify({ id, kind: "day", title: "", updated: 1, blocks: [{ id: "b1", type, content: [{ type: "text", text, styles: {} }] }] });

let root: Root;
const start = async () => {
  const { default: App } = await import("../src/App");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  root.render(<StrictMode><App /></StrictMode>); // like main.tsx: in development it loads the folder twice
  await vi.waitFor(() => expect(document.querySelector(".ProseMirror, .notice")).toBeTruthy(), 10_000);
};
const type = (text: string) => (document.querySelector(".ProseMirror") as any)?.editor.commands.insertContent(text);

beforeEach(() => {
  vi.resetModules();
  (window as any).__TAURI_INTERNALS__ = {};
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as any;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
  window.alert = vi.fn();
  disk.backwards = false;
  disk.root = mkdtempSync(join(tmpdir(), "sheaf-test-"));
  mkdirSync(join(disk.root, "Sheaf"));
  vi.doMock("@tauri-apps/plugin-fs", tauriFs(disk.root));
});
afterEach(async () => {
  window.dispatchEvent(new Event("pagehide")); // write what still waits
  await pause(50);
  root.unmount();
  document.body.innerHTML = "";
  rmSync(disk.root, { recursive: true, force: true });
});

test("typing in a healthy day is saved", async () => {
  writeFileSync(file(`${day(0)}.json`), note(day(0), "Buy bread"));
  await start();
  await vi.waitFor(() => {
    type("typed"); // again until the editor is ready for it
    expect(readFileSync(file(`${day(0)}.json`), "utf8")).toContain("typed");
  }, { timeout: 10_000, interval: 100 });
});

const damaged = {
  "a cut-off file": note(day(0), "Buy bread and call Anna").slice(0, -20),
  "an empty file": "",
  "JSON that is no note": "null",
  "a note with parts missing": JSON.stringify({ id: day(0), blocks: [] }),
  "a note with a broken block": JSON.stringify({ id: day(0), kind: "day", title: "", blocks: [null], updated: 1 }),
};
test.each(Object.entries(damaged))("%s is reported and survives typing", async (_, content) => {
  writeFileSync(file(`${day(0)}.json`), content);
  await start();
  for (let i = 0; i < 5; i++) {
    type("typed");
    await pause(100); // time for a wrong write to land
  }
  expect(readFileSync(file(`${day(0)}.json`), "utf8")).toBe(content);
  expect(document.querySelector(".notice")?.textContent).toContain("can't read this day's file");
  expect(document.querySelector(".ProseMirror")).toBeNull(); // nothing to type into
});

test("moving open tasks to a day with a cut-off file leaves that file and the tasks alone", async () => {
  const cut = note(day(1), "Dentist").slice(0, -20);
  writeFileSync(file(`${day(0)}.json`), note(day(0), "Buy bread", "checkListItem"));
  writeFileSync(file(`${day(1)}.json`), cut);
  await start();
  const move = await vi.waitFor(() => document.querySelector<HTMLButtonElement>(".roll") ?? expect.fail("no button yet"), 10_000);
  move.click();
  await pause(500);
  expect(readFileSync(file(`${day(1)}.json`), "utf8")).toBe(cut);
  expect(readFileSync(file(`${day(0)}.json`), "utf8")).toContain("Buy bread");
  expect(window.alert).toHaveBeenCalledOnce();
});

test.each(Object.entries({
  "an empty child block": { type: "paragraph", content: [], children: [null] },
  "a link without its target": { type: "paragraph", content: [{ type: "ref" }] },
  "a link with a text but no target": { type: "paragraph", content: [{ type: "ref", text: "" }] },
  "a block type the editor doesn't know": { type: "hologram", content: [] },
  "a heading the editor takes but can't draw": { type: "heading", props: { level: {} }, content: [] },
  "a table row without cells": { type: "table", content: { type: "tableContent", rows: [{}] } },
}))("%s in another day's file doesn't take today down", async (_, block) => {
  const broken = JSON.stringify({ id: day(-1), kind: "day", title: "", blocks: [block], updated: 1 });
  writeFileSync(file(`${day(-1)}.json`), broken);
  writeFileSync(file(`${day(0)}.json`), note(day(0), "Buy bread"));
  await start();
  expect(document.querySelector(".ProseMirror")?.textContent).toContain("Buy bread");
  document.querySelector<HTMLButtonElement>("[aria-label='Previous day']")!.click();
  await vi.waitFor(() => expect(document.querySelector(".notice")).toBeTruthy());
  expect(readFileSync(file(`${day(-1)}.json`), "utf8")).toBe(broken);
});

test("in the browser a note with an unknown block is reported and survives typing", async () => {
  delete (window as any).__TAURI_INTERNALS__;
  const notes = new Map([[day(0), { id: day(0), kind: "day", title: "", blocks: [{ type: "hologram" }], updated: 1 }]]);
  const before = JSON.stringify([...notes]);
  vi.doMock("idb-keyval", () => ({ entries: async () => [...notes], set: async (id: string, d: any) => notes.set(id, d) }));
  await start();
  type("typed");
  await pause(200);
  expect(document.querySelector(".notice")?.textContent).toContain("can't read this note");
  expect(JSON.stringify([...notes])).toBe(before);
});

describe.each([false, true])("a conflicted copy next to a note, folder read backwards: %s", (backwards) => {
  const copy = () => file(`${day(0)} (conflicted copy).json`);
  beforeEach(() => {
    disk.backwards = backwards;
    writeFileSync(copy(), note(day(0), "Call Anna"));
  });

  test("the note stays the note, the copy is shown, and an edit keeps both", async () => {
    writeFileSync(file(`${day(0)}.json`), note(day(0), "Buy bread"));
    await start();
    await vi.waitFor(() => {
      type("typed");
      expect(readFileSync(file(`${day(0)}.json`), "utf8")).toContain("typed");
    }, { timeout: 10_000, interval: 100 });
    expect(readFileSync(file(`${day(0)}.json`), "utf8")).toContain("Buy bread");
    expect(readFileSync(copy(), "utf8")).toBe(note(day(0), "Call Anna"));
    expect(document.querySelectorAll(".notice")).toHaveLength(1);
    const notice = document.querySelector(".notice")!.textContent;
    expect(notice).toContain(`${day(0)} (conflicted copy).json`);
    expect(notice).toContain("Call Anna");
  });

  test("a readable copy doesn't open up a damaged note", async () => {
    const cut = note(day(0), "Buy bread").slice(0, -20);
    writeFileSync(file(`${day(0)}.json`), cut);
    await start();
    expect(document.querySelector(".ProseMirror")).toBeNull();
    expect(document.body.textContent).toContain("can't read this day's file");
    expect(document.body.textContent).toContain("Call Anna");
    expect(readFileSync(file(`${day(0)}.json`), "utf8")).toBe(cut);
  });

  test("with only the copy left, its text is still there", async () => {
    await start();
    expect(document.querySelector(".ProseMirror")!.textContent).toContain("Call Anna");
  });
});

test("a file with another day's id inside belongs to the day in its name", async () => {
  writeFileSync(file(`${day(0)}.json`), note(day(-1), "Buy bread"));
  await start();
  expect(document.querySelector(".ProseMirror")!.textContent).toContain("Buy bread");
});
