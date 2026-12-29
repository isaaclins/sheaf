// Every note is one JSON file. On desktop and mobile they live in Documents/Sheaf,
// so any sync tool (iCloud, Dropbox, Syncthing, git) can carry them. In a browser
// they live in IndexedDB.
import * as idb from "idb-keyval";
import { BaseDirectory, documentDir, join } from "@tauri-apps/api/path";
import { mkdir, readDir, readTextFile, remove as rm, rename, writeFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { openPath } from "@tauri-apps/plugin-opener";

export type Doc = {
  id: string; // "2026-11-27" for daily notes, random otherwise
  kind: "day" | "doc" | "template";
  title: string;
  parent?: string;
  blocks: any[];
  updated: number;
};

export const native = "__TAURI_INTERNALS__" in window;
const opts = { baseDir: BaseDirectory.Document };
const DIR = "Sheaf";

export const unreadable = new Set<string>(); // notes the app can't open: never write over them
export const copies = new Map<string, { name: string; doc: Doc }[]>(); // other versions a sync tool left next to a note

const isDoc = (d: any): d is Doc =>
  typeof d?.id === "string" && ["day", "doc", "template"].includes(d.kind) && typeof d.title === "string" && Array.isArray(d.blocks);

// `check` takes a note's blocks the way the app does and throws where it can't.
export async function loadAll(check: (blocks: any[]) => void): Promise<Doc[]> {
  const readable = (id: string, doc: unknown): Doc[] => {
    try {
      if (isDoc(doc)) {
        check(doc.blocks);
        return [doc];
      }
    } catch {
      // reported below
    }
    unreadable.add(id);
    return [];
  };
  if (!native) return (await idb.entries<string, unknown>()).flatMap(([id, doc]) => readable(id, doc));
  await mkdir(DIR, { ...opts, recursive: true });
  const files = (await readDir(DIR, opts)).filter((f) => f.name.endsWith(".json"));
  const docs = new Map<string, Doc>();
  const others: { name: string; id: string; doc: Doc }[] = [];
  await Promise.all(
    files.map(async ({ name }) => {
      const id = name.slice(0, -".json".length);
      const json = await readTextFile(`${DIR}/${name}`, opts).then(JSON.parse).catch(() => null);
      for (const doc of readable(id, json)) {
        if (doc.id === id) docs.set(id, doc);
        else others.push({ name, id, doc });
      }
    }),
  );
  // A note is the file named after it, because that is the one save() writes. Any other file with its id is a copy.
  others.sort((a, b) => a.name.localeCompare(b.name));
  for (const { id, doc } of others) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(id)) docs.set(id, { ...doc, id, kind: "day" }); // a day's file saved under another day's name
  }
  copies.clear();
  for (const { name, id, doc } of others) {
    if (docs.has(id)) continue;
    if (docs.has(doc.id) || unreadable.has(doc.id)) copies.set(doc.id, [...(copies.get(doc.id) ?? []), { name, doc }]);
    else docs.set(doc.id, doc); // only the copy is left
  }
  return [...docs.values()];
}

export async function save(doc: Doc) {
  if (!native) return idb.set(doc.id, doc);
  // Write a temp file, then swap it in, so a failed write never damages the saved note.
  await writeTextFile(`${DIR}/${doc.id}.json.tmp`, JSON.stringify(doc), opts);
  await rename(`${DIR}/${doc.id}.json.tmp`, `${DIR}/${doc.id}.json`, { oldPathBaseDir: opts.baseDir, newPathBaseDir: opts.baseDir });
}

export async function remove(id: string) {
  if (!native) return idb.del(id);
  await rm(`${DIR}/${id}.json`, opts);
}

export const newId = () => crypto.randomUUID().slice(0, 8);

// Attachments are stored inside the note as data URLs that carry the file name.
export const toDataUrl = (f: File) =>
  new Promise<string>((ok) => {
    const r = new FileReader();
    r.onload = () => ok((r.result as string).replace(";base64,", `;name=${encodeURIComponent(f.name)};base64,`));
    r.readAsDataURL(f);
  });

// The editor opens attachments with window.open, which can't show data URLs. Save them instead.
export async function openAttachment(url: string) {
  const name = decodeURIComponent(url.match(/;name=([^;,]+)/)?.[1] ?? "attachment").replace(/[\\/]/g, "_");
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  if (!native) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes]));
    a.download = name;
    a.click();
    return;
  }
  await mkdir(`${DIR}/files`, { ...opts, recursive: true });
  await writeFile(`${DIR}/files/${name}`, bytes, opts);
  await openPath(await join(await documentDir(), DIR, "files", name));
}
