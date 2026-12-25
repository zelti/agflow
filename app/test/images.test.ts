// Pictures in a conversation: they reach the agent, stay in agflow's data folder, and the panel gets them back.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/daemon/server.ts";
import { imageType } from "../src/daemon/images.ts";
import { SessionManager } from "../src/daemon/manager.ts";
import { Store } from "../src/daemon/store.ts";
import type { Board, ProjectRegistry } from "../src/shared/contracts.ts";
import type { Project, SessionInfo } from "../src/shared/types.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const dir = mkdtempSync(join(tmpdir(), "agflow-images-"));
const project = { name: "proj", path: join(dir, "proj") } as Project;
const KEYS = ["AGFLOW_AGY_ACP", "FAKE_AGENT_LOG", "FAKE_AGENT_ANY_MODEL", "AGFLOW_HOME"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
let manager: SessionManager;
let app: ReturnType<typeof createApp>;

beforeAll(() => {
  Object.assign(process.env, { AGFLOW_AGY_ACP: join(import.meta.dir, "fake-agent.ts"), FAKE_AGENT_ANY_MODEL: "1", AGFLOW_HOME: join(dir, "home") });
  delete process.env.FAKE_AGENT_LOG;
  mkdirSync(join(project.path, ".agflow"), { recursive: true });
  writeFileSync(join(project.path, ".agflow", "VERSION"), "2.8.1\n");
  manager = new SessionManager(new Store(":memory:"));
  const projects = { list: async () => [project], get: async () => project } as unknown as ProjectRegistry;
  app = createApp({ manager, projects, board: {} as Board, quota: () => [] });
});
afterAll(async () => {
  await manager.closeAll();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const idle = async (id: string) => {
  for (let i = 0; i < 200 && manager.require(id).busy; i++) await Bun.sleep(20);
};
const sent = (id: string) => manager.history(id).flatMap((e) => (e.event.type === "user" ? [e.event] : []));

test("a conversation starts with a picture alone, and takes more with text", async () => {
  const res = await post("/sessions", { project: "proj", role: "free", agent: "agy", model: "gemini-4-hydrogen-medium", images: [{ data: PNG }] });
  expect(res.status).toBe(200);
  const { id } = (await res.json()) as SessionInfo;
  await idle(id);
  expect(manager.require(id).lastReply()).toBe("saw image/png");
  const [first] = sent(id);
  expect(first).toMatchObject({ text: "" });
  const name = first!.images![0]!;

  const image = await app.request(`/sessions/${id}/images/${name}`);
  expect(image.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await image.arrayBuffer()).toString("base64")).toBe(PNG);
  const folder = join(dir, "home", "data", "images", id);
  expect(statSync(join(folder, name)).mode & 0o777).toBe(0o600);
  expect(existsSync(join(project.path, "images"))).toBe(false);

  expect((await post(`/sessions/${id}/prompt`, { text: "and these", images: [{ data: PNG }, { data: PNG }] })).status).toBe(200);
  await idle(id);
  expect(manager.require(id).lastReply()).toBe("saw image/png, image/png");
  expect(sent(id)[1]!.images).toHaveLength(2);

  // Refused: not an image (nothing is kept, not even the good one), too many, an empty message, names outside the folder.
  const before = readdirSync(folder).length;
  const bad = [{ images: [{ data: PNG }, { data: btoa("<svg onload=alert(1)>") }] }, { images: Array(6).fill({ data: PNG }) }, { text: "" }];
  for (const body of bad) expect((await post(`/sessions/${id}/prompt`, body)).status).toBe(400);
  expect(readdirSync(folder)).toHaveLength(before);
  for (const path of ["..%2F..%2Fagflow.db", "x.png"]) expect((await app.request(`/sessions/${id}/images/${path}`)).status).toBe(404);
}, 20000);

test("the type comes from the bytes", () => {
  expect(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
  expect(imageType(Buffer.from("RIFF0000WEBPVP8 "))).toBe("image/webp");
  expect(imageType(Buffer.from("GIF89a"))).toBeUndefined();
});
