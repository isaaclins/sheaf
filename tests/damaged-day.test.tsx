// @vitest-environment jsdom
// Runs the real app on a real temp folder, with only Tauri's file calls swapped for Node's.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const disk = vi.hoisted(() => ({ root: "" }));
vi.mock("@tauri-apps/plugin-fs", async () => {
  const fs = await import("node:fs/promises");
  const at = (p: string) => `${disk.root}/${p}`;
  return {
    mkdir: (p: string) => fs.mkdir(at(p), { recursive: true }),
    readDir: async (p: string) => (await fs.readdir(at(p))).map((name) => ({ name })),
    readTextFile: (p: string) => fs.readFile(at(p), "utf8"),
    writeTextFile: (p: string, s: string) => fs.writeFile(at(p), s),
    writeFile: (p: string, b: Uint8Array) => fs.writeFile(at(p), b),
    rename: (a: string, b: string) => fs.rename(at(a), at(b)),
    remove: (p: string) => fs.rm(at(p)),
  };
});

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
  root.render(<App />);
  await vi.waitFor(() => expect(document.querySelector("h1")).toBeTruthy());
  await pause(100);
};
const type = async (text: string) => {
  const editor = (document.querySelector(".ProseMirror") as any)?.editor;
  editor?.commands.insertContent(text);
  await pause(600);
};

beforeEach(() => {
  vi.resetModules();
  (window as any).__TAURI_INTERNALS__ = {};
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as any;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
  window.alert = vi.fn();
  disk.root = mkdtempSync(join(tmpdir(), "sheaf-test-"));
  mkdirSync(join(disk.root, "Sheaf"));
});
afterEach(() => {
  root.unmount();
  document.body.innerHTML = "";
  rmSync(disk.root, { recursive: true, force: true });
});

test("typing in a healthy day is saved", async () => {
  writeFileSync(file(`${day(0)}.json`), note(day(0), "Buy bread"));
  await start();
  await type("typed");
  expect(readFileSync(file(`${day(0)}.json`), "utf8")).toContain("typed");
});

test("a cut-off day file is reported and survives typing", async () => {
  const cut = note(day(0), "Buy bread and call Anna").slice(0, -20);
  writeFileSync(file(`${day(0)}.json`), cut);
  await start();
  await type("typed");
  expect(readFileSync(file(`${day(0)}.json`), "utf8")).toBe(cut);
  expect(document.body.textContent).toContain("can't read this day's file");
});

test("moving open tasks to a day with a cut-off file leaves that file and the tasks alone", async () => {
  const cut = note(day(1), "Dentist").slice(0, -20);
  const today = note(day(0), "Buy bread", "checkListItem");
  writeFileSync(file(`${day(0)}.json`), today);
  writeFileSync(file(`${day(1)}.json`), cut);
  await start();
  document.querySelector<HTMLButtonElement>(".roll")!.click();
  await pause(600);
  expect(readFileSync(file(`${day(1)}.json`), "utf8")).toBe(cut);
  expect(readFileSync(file(`${day(0)}.json`), "utf8")).toContain("Buy bread");
  expect(window.alert).toHaveBeenCalledOnce();
});
