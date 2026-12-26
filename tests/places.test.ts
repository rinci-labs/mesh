/** Looking through folders and starting agents in them, from this device and from another. */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browse, CLOSED, StartHost } from "../src/places";
import { startable } from "../src/setup";
import { folderKey, Store } from "../src/store";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const temporary = () => {
  const folder = mkdtempSync(join(tmpdir(), "mesh-places-"));
  folders.push(folder);
  return folder;
};

/** A host that lets others start agents, with the given folders kept out. */
function host(excluded: string[] = []): StartHost {
  const store = new Store(temporary());
  store.update((config) => {
    config.starts = true;
    config.excluded = excluded.map(folderKey);
  });
  return new StartHost(store, async () => {});
}

test("another device gets one answer for every folder it may not open", async () => {
  const root = temporary();
  const kept = join(root, "kept");
  mkdirSync(join(kept, "inside"), { recursive: true });
  mkdirSync(join(root, ".secret"));
  const there = host([kept]);
  const refused = [join(root, ".secret"), kept, join(kept, "inside"), join(root, "missing")];
  if (process.platform === "win32") refused.push("\\\\host\\share", "\\\\?\\C:\\", "\\\\.\\C:\\", "//host/share", "relative");
  else refused.push("//host/share", "relative");
  for (const path of refused) {
    const browsed = await there.browse(`device-${path}`, path);
    expect(browsed.error).toBe(CLOSED);
    expect(browsed.folders).toEqual([]);
  }
  expect((await there.browse("one", root)).error).toBe("");
});

test("looking through a large folder stops at what is sent, without hidden ones", async () => {
  const root = temporary();
  for (let index = 0; index < 400; index++) mkdirSync(join(root, `folder${index}`));
  mkdirSync(join(root, ".hidden"));
  const started = Date.now();
  const browsed = await browse(new Store(temporary()), root);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(browsed.folders.length).toBe(300);
  expect(browsed.more).toBeGreaterThan(0);
  expect(browsed.folders.some(({ name }) => name.startsWith("."))).toBe(false);
});

const program = startable()[0];

test.skipIf(!program)("another device can start in a plain folder but not a hidden one", async () => {
  const root = temporary();
  mkdirSync(join(root, ".aws"));
  mkdirSync(join(root, "work"));
  const there = host();
  const id = [program!.program, ...program!.args].join(" ");
  await expect(there.prepare({ program: id, repos: [{ folder: join(root, ".aws") }] }, true)).rejects.toThrow(CLOSED);
  const { folder } = await there.prepare({ program: id, repos: [{ folder: join(root, "work") }] }, true);
  expect(folderKey(folder)).toBe(folderKey(join(root, "work")));
});
