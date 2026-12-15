import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PAIR_CODE_RE, QueError, normalizePairCode } from "./que-client.js";
/**
 * QUE MCP araçları (1.1 — MCP_PLAN.md §3.5). Hepsi TASARIM: hiçbiri ışığa bir şey göndermez.
 * Sahnede görmek için operatör QUE'da GO'ya basar. Her değişiklik QUE'da bildirimle görünür ve Undo ile geri alınır.
 *
 * Asistana gösterilen dil: QUE'nun ekranındaki adlar (fixture, group, scene, cue list, palette, FX).
 * Kimlikler (id) yalnız bir sonraki araç çağrısında kullanılsın diye verilir.
 */
const ok = (data) => ({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 1) }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] });
/** Araç gövdesini hataya karşı sar: QUE'nun reddi asistana okunur bir hata olarak döner. */
function guard(fn) {
    return async (a) => {
        try {
            return await fn(a);
        }
        catch (e) {
            return fail(e);
        }
    };
}
const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const DELETE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
/** Aynı çağrıyı tekrarlamak sonucu değiştirmez (ad değiştirme, değer yazma, kaydetme). */
const EDIT = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Bir listenin TAMAMINI değiştirir: verilmeyen öğeler silinir (Undo ile geri gelir). */
const REPLACE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
/** Işık değeri (asistanın gönderdiği sade alanlar → QUE'nun biçimi). */
const LightArgs = {
    on: z.boolean().optional().describe("Lamp on/off. Setting a brightness above 0 implies on."),
    brightness: z.number().min(0).max(100).optional().describe("0–100 %"),
    hue: z.number().min(0).max(360).optional().describe("Colour hue in degrees (0 red, 30 orange, 60 yellow, 120 green, 240 blue, 300 magenta). Needs saturation."),
    saturation: z.number().min(0).max(100).optional().describe("0 = white, 100 = full colour"),
    temperatureK: z.number().min(2000).max(6500).optional().describe("White colour temperature in kelvin (2200 warm … 6500 cold). Use instead of hue/saturation for whites.")
};
function toState(a) {
    const s = {};
    if (a.on !== undefined)
        s.on = a.on;
    if (a.brightness !== undefined) {
        s.brightness = a.brightness;
        if (a.on === undefined)
            s.on = a.brightness > 0;
    }
    if (a.hue !== undefined || a.saturation !== undefined)
        s.color = { hue: a.hue ?? 0, saturation: a.saturation ?? 100 };
    if (a.temperatureK !== undefined)
        s.temperatureK = a.temperatureK;
    return s;
}
const Target = {
    fixtureIds: z.array(z.string()).optional().describe("Fixture ids"),
    groupIds: z.array(z.string()).optional().describe("Group ids (all their fixtures)")
};
function toTarget(a) {
    if (!a.fixtureIds?.length && !a.groupIds?.length)
        throw new QueError("VALIDATION_ERROR", "Give fixtureIds or groupIds.");
    return { ...(a.fixtureIds?.length ? { fixtureIds: a.fixtureIds } : {}), ...(a.groupIds?.length ? { groupIds: a.groupIds } : {}) };
}
const secToMs = (s) => (s === undefined ? undefined : Math.round(s * 1000));
/**
 * Kısa sahne biçimi (Okan 14 Ara, BEA raporu: uzun fixture kimlikleri her sahnede tekrar ediyordu):
 * { "ARKA": { b: 45, h: 235, s: 100 }, "Front 1": { k: 2700, b: 60 }, "ÖN": { on: false } } — anahtar fixture ya da grup ADI (veya kimliği).
 */
const LookValue = z.object({
    on: z.boolean().optional(), b: z.number().min(0).max(100).optional().describe("brightness %"),
    h: z.number().min(0).max(360).optional().describe("hue °"), s: z.number().min(0).max(100).optional().describe("saturation %"),
    k: z.number().min(2000).max(6500).optional().describe("white temperature K")
});
const Looks = z.record(z.string(), LookValue).describe('Compact values keyed by fixture or group NAME (or id), e.g. {"ARKA":{"b":45,"h":235,"s":100},"Front 1":{"k":2700,"b":60}}. b = brightness %, h = hue °, s = saturation %, k = white temperature K, on = false for off.');
export function registerTools(server, que) {
    const st = que.state;
    const fixtureName = (id) => st.fixtures.find((f) => f.id === id)?.name ?? id;
    const sceneName = (id) => { const c = st.cues.find((x) => x.id === id); return c ? `${c.number} · ${c.name}` : id; };
    /** Ad ya da kimlik → hedef (önce fixture, sonra grup; büyük/küçük harf fark etmez). */
    const resolveName = (key) => {
        const k = key.trim().toLocaleLowerCase("tr");
        const f = st.fixtures.find((x) => x.id === key || x.name.toLocaleLowerCase("tr") === k);
        if (f)
            return { fixtureIds: [f.id] };
        const g = st.groups.find((x) => x.id === key || x.name.toLocaleLowerCase("tr") === k);
        if (g)
            return { groupIds: [g.id] };
        throw new QueError("VALIDATION_ERROR", `No fixture or group named "${key}" (que_list_fixtures / que_list_groups).`);
    };
    const looksToEntries = (looks) => Object.entries(looks).map(([key, v]) => ({
        target: resolveName(key), state: toState({ on: v.on, brightness: v.b, hue: v.h, saturation: v.s, temperatureK: v.k })
    }));
    const levelEntries = (entries, looks) => [...(entries ?? []).map((e) => ({ target: toTarget(e), state: toState(e) })), ...(looks ? looksToEntries(looks) : [])];
    // ── Okuma ──────────────────────────────────────────────────────────────
    /**
     * D1 (15 Ara): eşleştirme kodu sohbette. Kod yalnız bellekte kalır ve hiçbir cevapta geri yazılmaz.
     * Tahmin denemesine karşı: dakikada en çok 5 reddedilen kod (kod ~50 bit, yine de sınırsız deneme olmasın).
     */
    const refusals = [];
    server.registerTool("que_pair", {
        title: "Pair with QUE",
        description: "Connect to QUE on this computer with the pairing code the user reads from QUE → Settings → AI assistant (the assistant must be turned on there). " +
            "Use it when another tool says QUE is not paired or refused the code. Spaces and dashes in the code are fine. " +
            "The code stays in memory only for this session; it is never saved to a file. Changes nothing in the show.",
        inputSchema: { code: z.string().min(1).max(40).describe("The 10-character pairing code, e.g. \"ABCDE FGHJK\"") },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false }
    }, guard(async ({ code }) => {
        const now = Date.now();
        while (refusals.length && now - refusals[0] > 60_000)
            refusals.shift();
        if (refusals.length >= 5)
            throw new QueError("TOO_MANY_TRIES", "Too many wrong pairing codes. Wait a minute, then ask the user to read the code again from QUE → Settings → AI assistant.");
        const clean = normalizePairCode(code);
        if (!PAIR_CODE_RE.test(clean))
            throw new QueError("VALIDATION_ERROR", "That does not look like a QUE pairing code: it has 10 letters and digits (no I, O, 0 or 1). Ask the user to read it again from QUE → Settings → AI assistant.");
        que.setPairCode(clean);
        try {
            await que.connect();
        }
        catch (e) {
            if (e instanceof QueError && e.code === "MCP_REFUSED")
                refusals.push(now);
            throw e;
        }
        return ok({ paired: true, show: st.project?.name ?? st.status?.project?.name ?? null, next: "Call que_overview to see the open show." });
    }));
    server.registerTool("que_overview", {
        title: "Show overview",
        description: "Start here. The open QUE show: name, counts, whether QUE is in SHOW (then you can only read), and how to work. Nothing you do reaches the lights; the operator presses GO in QUE to see a scene.",
        inputSchema: {},
        annotations: READ
    }, guard(async () => {
        await que.connect();
        const unpatched = st.fixtures.filter((f) => f.patchStatus === "UNPATCHED").length;
        const file = (await que.projects().catch(() => [])).find((p) => p.open)?.file ?? null;
        return ok({
            show: st.project?.name ?? st.status?.project?.name ?? null,
            showFile: file,
            unsavedChanges: st.project?.dirty ?? null,
            tempoBpm: st.status?.tempo?.bpm ?? null,
            fixtures: st.fixtures.length,
            unpatchedFixtures: unpatched,
            groups: st.groups.length,
            scenes: st.cues.length,
            cueListRows: st.stack?.items.length ?? 0,
            palettes: st.palettes.length,
            fxLibrary: st.presets.filter((p) => !p.builtin).length,
            howToWork: [
                "You design; the operator runs the lights. You cannot GO, set LIVE, BLACKOUT, start FX or patch lamps.",
                "A scene (cue) holds a look: per-fixture on / brightness / colour or white temperature.",
                "Check showFile before writing: it is the show you are editing. Other shows: que_list_projects / que_open_project / que_new_project.",
                "To build a look: que_create_scene (empty or copied), then que_set_scene_levels. Many scenes at once: que_create_scenes. Read one with que_get_scene.",
                "FX on a scene: que_set_scene_fx (saved in the scene, starts when the operator presses GO). FX shapes live in the library (que_list_fx / que_create_fx / que_update_fx).",
                "DESK: faders are the groups (one fader per group, named after it); buttons play scenes or FX (que_get_desk / que_set_desk_buttons).",
                "The cue list is the running order of scenes with HOLD or FOLLOW: add rows with que_add_cue_rows, change one with que_update_cue_row; que_set_cue_list replaces the whole list.",
                "Every change shows up in QUE at once and the operator can Undo it (que_undo also works). que_save writes the show file (unsavedChanges tells you if it is needed).",
                "Check an FX without the lights: que_preview_fx gives the lamp values it would make in a scene at given moments.",
                "PLOT drawings (stage outline, set pieces, labels): que_list_drawings / que_set_drawings / que_delete_drawings.",
                "Use fixture and group names when you talk to the operator; ids are only for the next tool call."
            ]
        });
    }));
    server.registerTool("que_list_fixtures", {
        title: "Fixtures",
        description: "All fixtures (the lights in the show): id, name, tags, type, colour ability, PLOT position (0–1, 0,0 = top-left = upstage left as drawn), LED strip cells, patched or not.",
        inputSchema: {},
        annotations: READ
    }, guard(async () => {
        await que.connect();
        return ok(st.fixtures.map((f) => ({
            id: f.id, name: f.name, tags: f.tags, type: f.fixtureType ?? null,
            // Patch'siz fixture'ın yeteneği tipinden (BEA raporu: patch'siz RGBW "colour: false" görünüyordu).
            colour: f.patchStatus === "UNPATCHED" ? f.fixtureType === "RGB" || f.fixtureType === "RGBW" : f.capabilities.color,
            whiteTemperature: f.patchStatus === "UNPATCHED" ? f.fixtureType === "RGBW" || f.fixtureType === "TUNABLE_WHITE" : f.capabilities.colorTemperature,
            position: f.position ?? null, ...(f.cells && f.cells > 1 ? { stripCells: f.cells } : {}),
            patched: f.patchStatus !== "UNPATCHED", ...(f.notes ? { notes: f.notes } : {})
        })));
    }));
    server.registerTool("que_list_groups", {
        title: "Groups",
        description: "Groups of fixtures (id, name, fixture names).",
        inputSchema: {},
        annotations: READ
    }, guard(async () => {
        await que.connect();
        return ok(st.groups.map((g) => ({ id: g.id, name: g.name, fixtureIds: g.fixtureIds, fixtures: g.fixtureIds.map(fixtureName) })));
    }));
    server.registerTool("que_list_scenes", {
        title: "Scenes",
        description: "Saved scenes (cues): id, number, name, fade seconds, notes, main colours, attached FX. Values per fixture: que_get_scene. For long shows use from/to (positions, 1 = first) or compact (id, number, name only).",
        inputSchema: { from: z.number().int().min(1).optional(), to: z.number().int().min(1).optional(), compact: z.boolean().optional() },
        annotations: READ
    }, guard(async ({ from, to, compact }) => {
        await que.connect();
        const list = st.cues.slice((from ?? 1) - 1, to ?? undefined);
        if (compact)
            return ok({ total: st.cues.length, scenes: list.map((c) => [c.id, c.number, c.name]) });
        return ok(list.map((c) => ({
            id: c.id, number: c.number, name: c.name, fadeSeconds: c.fadeMs / 1000, fixtures: c.fixtureCount,
            ...(c.swatch?.length ? { colours: c.swatch } : {}), ...(c.notes ? { notes: c.notes } : {}), ...(c.fx?.length ? { fx: c.fx.map((e) => e.name) } : c.effect ? { fx: [c.effect.name] } : {})
        })));
    }));
    server.registerTool("que_get_scene", {
        title: "Scene values",
        description: "The saved values of one scene, per fixture (on, brightness %, colour hue/saturation or white temperature K), and the FX saved in it.",
        inputSchema: { sceneId: z.string() },
        annotations: READ
    }, guard(async ({ sceneId }) => {
        const { levels, effects } = await que.sceneDetail(sceneId);
        return ok({
            scene: sceneName(sceneId),
            fx: effects.map((e) => ({ fxId: e.presetId ?? null, name: e.name ?? e.type, fixtures: e.fixtureIds.map(fixtureName), fixtureIds: e.fixtureIds })),
            fixtures: Object.entries(levels).map(([id, s]) => ({
                fixtureId: id, name: fixtureName(id), on: s.on ?? null, ...(s.brightness !== undefined ? { brightness: s.brightness } : {}),
                ...(s.color ? { hue: s.color.hue, saturation: s.color.saturation } : {}), ...(s.temperatureK !== undefined ? { temperatureK: s.temperatureK } : {})
            }))
        });
    }));
    server.registerTool("que_get_cue_list", {
        title: "Cue list",
        description: "The running order of the show: each row plays a scene. HOLD waits for GO; FOLLOW starts by itself after followSeconds. Optional fade override, notes and trigger (the line or moment the operator waits for). fromRow/toRow limit long lists.",
        inputSchema: { fromRow: z.number().int().min(1).optional(), toRow: z.number().int().min(1).optional() },
        annotations: READ
    }, guard(async ({ fromRow, toRow }) => {
        await que.connect();
        const all = st.stack?.items ?? [];
        const start = (fromRow ?? 1) - 1;
        return ok(all.slice(start, toRow ?? undefined).map((i, k) => ({
            row: start + k + 1, rowId: i.id, sceneId: i.cueId, scene: sceneName(i.cueId), mode: i.mode, followSeconds: i.followDelayMs / 1000,
            ...(i.fadeMs !== undefined ? { fadeSeconds: i.fadeMs / 1000 } : {}), ...(i.notes ? { notes: i.notes } : {}), ...(i.trigger ? { trigger: i.trigger } : {})
        })));
    }));
    server.registerTool("que_list_palettes", {
        title: "Palettes",
        description: "Saved colour / brightness palettes (id, name, values).",
        inputSchema: {},
        annotations: READ
    }, guard(async () => {
        await que.connect();
        return ok(st.palettes.map((p) => ({ id: p.id, name: p.name, state: p.state, ...(p.notes ? { notes: p.notes } : {}) })));
    }));
    server.registerTool("que_list_fx", {
        title: "FX library",
        description: "FX in the library: id, name, built-in or yours, and a one-line summary of the tracks. userOnly hides the built-in FX; detail gives the full track definitions.",
        inputSchema: { userOnly: z.boolean().optional(), detail: z.boolean().optional() },
        annotations: READ
    }, guard(async ({ userOnly, detail }) => {
        await que.connect();
        const list = st.presets.filter((p) => !userOnly || !p.builtin);
        const sum = (t) => `${t.parameter} ${t.relative ? "±scene " : ""}${t.min}…${t.max} ${t.shape.toLowerCase()} ${t.periodMs / 1000}s`;
        return ok(list.map((p) => ({ id: p.id, name: p.name, builtIn: !!p.builtin,
            ...(detail ? (p.spec ? { spec: p.spec } : { type: p.type }) : { summary: p.spec ? p.spec.tracks.map(sum).join(" + ") + (p.spec.tempo ? ` · ${p.spec.tempo.beats} beats/cycle` : "") : p.type }) })));
    }));
    server.registerTool("que_get_tempo", {
        title: "Tempo",
        description: "QUE's current tempo (BPM) or null. The operator sets it with TAP on the DESK (or types a BPM). FX with a tempo lock (tempoBeats) follow it; without a tempo they use their own period.",
        inputSchema: {},
        annotations: READ
    }, guard(async () => {
        await que.connect();
        return ok({ bpm: st.status?.tempo?.bpm ?? null });
    }));
    server.registerTool("que_preview_fx", {
        title: "Preview FX values",
        description: "Read only: nothing reaches the lights. The values an FX would give each lamp at the given moments (seconds after it starts), on top of a scene (relative tracks move around that scene's values). Use it to check amplitudes before saving FX into scenes.",
        inputSchema: {
            fxId: z.string(), sceneId: z.string().optional(),
            fixtureIds: z.array(z.string()).optional(), groupIds: z.array(z.string()).optional(),
            atSeconds: z.array(z.number().min(0).max(3600)).min(1).max(24).default([0, 0.5, 1, 1.5, 2])
        },
        annotations: READ
    }, guard(async (a) => {
        const target = a.fixtureIds?.length || a.groupIds?.length ? toTarget(a) : undefined;
        const frames = await que.previewFx(a.fxId, a.atSeconds.map((x) => Math.round(x * 1000)), a.sceneId, target);
        const short = (v) => ({ ...(v.on === false ? { on: false } : {}), ...(v.brightness !== undefined ? { b: v.brightness } : {}), ...(v.color ? { h: v.color.hue, s: v.color.saturation } : {}), ...(v.temperatureK !== undefined ? { k: v.temperatureK } : {}) });
        return ok(frames.map((f) => ({ atSeconds: f.atMs / 1000, lamps: Object.fromEntries(Object.entries(f.values).map(([id, v]) => [fixtureName(id), short(v)])) })));
    }));
    // ── Fixture'lar ve gruplar ─────────────────────────────────────────────
    server.registerTool("que_create_fixtures", {
        title: "Create fixtures",
        description: "Add fixtures to the design (not patched to any lamp; the operator patches them in QUE). Returns their ids.",
        inputSchema: {
            fixtures: z.array(z.object({
                name: z.string().min(1).max(40),
                type: z.enum(["RGB", "RGBW", "TUNABLE_WHITE", "WHITE"]).optional(),
                tags: z.array(z.string()).optional(),
                notes: z.string().optional()
            })).min(1).max(100)
        },
        annotations: WRITE
    }, guard(async ({ fixtures }) => {
        await que.connect(); // durum yüklü olsun: "yeni" öğeyi önceki listeyle karşılaştırarak buluruz
        const made = [];
        for (const f of fixtures) {
            const before = new Set(st.fixtures.map((x) => x.id));
            await que.request({ type: "fixture.create", name: f.name, ...(f.type ? { fixtureType: f.type } : {}), ...(f.tags ? { tags: f.tags } : {}), ...(f.notes ? { notes: f.notes } : {}) });
            const n = await que.waitFor(() => st.fixtures.find((x) => !before.has(x.id)));
            if (n)
                made.push({ id: n.id, name: n.name });
        }
        return ok({ created: made });
    }));
    server.registerTool("que_update_fixture", {
        title: "Edit fixture",
        description: "Rename a fixture, set its tags, type or notes.",
        inputSchema: {
            fixtureId: z.string(), name: z.string().min(1).max(40).optional(), tags: z.array(z.string()).optional(),
            type: z.enum(["RGB", "RGBW", "TUNABLE_WHITE", "WHITE"]).optional(), notes: z.string().nullable().optional()
        },
        annotations: EDIT
    }, guard(async (a) => {
        await que.request({ type: "fixture.update", fixtureId: a.fixtureId, ...(a.name ? { name: a.name } : {}), ...(a.tags ? { tags: a.tags } : {}), ...(a.type ? { fixtureType: a.type } : {}), ...(a.notes !== undefined ? { notes: a.notes } : {}) });
        return ok(`Updated ${fixtureName(a.fixtureId)}.`);
    }));
    server.registerTool("que_delete_fixture", {
        title: "Delete fixture",
        description: "Remove a fixture from the design (the operator can Undo).",
        inputSchema: { fixtureId: z.string() },
        annotations: DELETE
    }, guard(async ({ fixtureId }) => {
        const name = fixtureName(fixtureId);
        await que.request({ type: "fixture.delete", fixtureId });
        return ok(`Deleted ${name}.`);
    }));
    server.registerTool("que_place_fixtures", {
        title: "Place on PLOT",
        description: "Set fixtures' positions on the PLOT (stage plan). x and y are 0–1 (0,0 top-left of the plan, 1,1 bottom-right). null removes the position.",
        inputSchema: {
            positions: z.array(z.object({ fixtureId: z.string(), x: z.number().min(0).max(1).nullable(), y: z.number().min(0).max(1).nullable() })).min(1).max(500)
        },
        annotations: EDIT
    }, guard(async ({ positions }) => {
        await que.request({ type: "plot.update", positions: positions.map((p) => ({ fixtureId: p.fixtureId, position: p.x === null || p.y === null ? null : { x: p.x, y: p.y } })) });
        return ok(`Placed ${positions.length} fixture(s).`);
    }));
    server.registerTool("que_create_group", {
        title: "Create group",
        description: "Make a group of fixtures (e.g. FRONT, BACK, all RAMPs). Returns its id.",
        inputSchema: { name: z.string().min(1).max(40), fixtureIds: z.array(z.string()).min(1) },
        annotations: WRITE
    }, guard(async ({ name, fixtureIds }) => {
        await que.connect();
        const before = new Set(st.groups.map((g) => g.id));
        await que.request({ type: "group.create", name, fixtureIds });
        const g = await que.waitFor(() => st.groups.find((x) => !before.has(x.id)));
        return ok({ created: g ? { id: g.id, name: g.name } : name });
    }));
    server.registerTool("que_update_group", {
        title: "Edit group",
        description: "Rename a group or replace its fixtures.",
        inputSchema: { groupId: z.string(), name: z.string().min(1).max(40).optional(), fixtureIds: z.array(z.string()).optional() },
        annotations: EDIT
    }, guard(async (a) => {
        await que.request({ type: "group.update", groupId: a.groupId, ...(a.name ? { name: a.name } : {}), ...(a.fixtureIds ? { fixtureIds: a.fixtureIds } : {}) });
        return ok("Group updated.");
    }));
    server.registerTool("que_delete_group", {
        title: "Delete group",
        description: "Delete a group (its fixtures stay; the operator can Undo).",
        inputSchema: { groupId: z.string() },
        annotations: DELETE
    }, guard(async ({ groupId }) => {
        await que.request({ type: "group.delete", groupId });
        return ok("Group deleted.");
    }));
    // ── Sahneler ve cue listesi ────────────────────────────────────────────
    server.registerTool("que_create_scene", {
        title: "Create scene",
        description: "Make a new scene without touching the lights: empty (every patched fixture off) or a copy of another scene. Then fill it with que_set_scene_levels. Returns its id.",
        inputSchema: {
            name: z.string().min(1).max(64).optional(), number: z.string().max(16).optional(),
            fadeSeconds: z.number().min(0).max(600).optional().describe("Fade time when this scene plays"),
            notes: z.string().optional(), copyFromSceneId: z.string().optional()
        },
        annotations: WRITE
    }, guard(async (a) => {
        await que.connect();
        const before = new Set(st.cues.map((c) => c.id));
        const fadeMs = secToMs(a.fadeSeconds);
        await que.request({ type: "cue.create", ...(a.name ? { name: a.name } : {}), ...(a.number ? { number: a.number } : {}), ...(fadeMs !== undefined ? { fadeMs } : {}), ...(a.notes ? { notes: a.notes } : {}), ...(a.copyFromSceneId ? { copyFrom: a.copyFromSceneId } : {}) });
        const c = await que.waitFor(() => st.cues.find((x) => !before.has(x.id)));
        return ok({ created: c ? { id: c.id, number: c.number, name: c.name } : null });
    }));
    server.registerTool("que_set_scene_levels", {
        title: "Write scene values",
        description: "Write values into a saved scene, without touching the lights. Each entry targets fixtures and/or groups; only the fields you give change (others keep their value). Example: front group warm white 60 % → {groupIds:[front], brightness:60, temperatureK:2700}. Shorter: looks keyed by name, e.g. {\"ÖN\":{\"k\":2700,\"b\":60}}.",
        inputSchema: {
            sceneId: z.string(),
            entries: z.array(z.object({ ...Target, ...LightArgs })).max(200).optional(),
            looks: Looks.optional()
        },
        annotations: EDIT
    }, guard(async ({ sceneId, entries, looks }) => {
        await que.connect();
        const all = levelEntries(entries, looks);
        if (all.length === 0)
            throw new QueError("VALIDATION_ERROR", "Give entries or looks.");
        await que.request({ type: "cue.levels", cueId: sceneId, entries: all });
        return ok(`Scene ${sceneName(sceneId)} updated. The operator presses GO in QUE to see it.`);
    }));
    server.registerTool("que_update_scene", {
        title: "Edit scene",
        description: "Rename a scene, change its number, fade time or notes.",
        inputSchema: { sceneId: z.string(), name: z.string().min(1).max(64).optional(), number: z.string().max(16).optional(), fadeSeconds: z.number().min(0).max(600).optional(), notes: z.string().nullable().optional() },
        annotations: EDIT
    }, guard(async (a) => {
        const fadeMs = secToMs(a.fadeSeconds);
        await que.request({ type: "cue.update", cueId: a.sceneId, ...(a.name ? { name: a.name } : {}), ...(a.number ? { number: a.number } : {}), ...(fadeMs !== undefined ? { fadeMs } : {}), ...(a.notes !== undefined ? { notes: a.notes } : {}) });
        return ok(`Scene ${sceneName(a.sceneId)} updated.`);
    }));
    server.registerTool("que_delete_scene", {
        title: "Delete scene",
        description: "Delete a saved scene (the operator can Undo).",
        inputSchema: { sceneId: z.string() },
        annotations: DELETE
    }, guard(async ({ sceneId }) => {
        const name = sceneName(sceneId);
        await que.request({ type: "cue.delete", cueId: sceneId });
        return ok(`Deleted scene ${name}.`);
    }));
    server.registerTool("que_set_cue_list", {
        title: "Set cue list",
        description: "Replace the whole running order. Each row plays a scene; HOLD waits for the operator's GO, FOLLOW starts by itself followSeconds after the previous row. Read the current list first (que_get_cue_list) and send it back complete: rows you leave out are removed. Keep rowId for existing rows.",
        inputSchema: {
            rows: z.array(z.object({
                rowId: z.string().optional().describe("Existing row id (from que_get_cue_list); leave out for a new row"),
                sceneId: z.string(), mode: z.enum(["HOLD", "FOLLOW"]).default("HOLD"),
                followSeconds: z.number().min(0).max(600).default(0), fadeSeconds: z.number().min(0).max(600).optional(),
                notes: z.string().optional(), trigger: z.string().optional()
            })).max(999)
        },
        annotations: REPLACE
    }, guard(async ({ rows }) => {
        const items = rows.map((r) => {
            const fadeMs = secToMs(r.fadeSeconds);
            return { id: r.rowId ?? `row-${randomUUID()}`, cueId: r.sceneId, mode: r.mode, followDelayMs: secToMs(r.followSeconds) ?? 0,
                ...(fadeMs !== undefined ? { fadeMs } : {}), ...(r.notes ? { notes: r.notes } : {}), ...(r.trigger ? { trigger: r.trigger } : {}) };
        });
        await que.request({ type: "cuestack.update", items });
        return ok(`Cue list set: ${items.length} row(s).`);
    }));
    // ── Paletler ve FX kütüphanesi ─────────────────────────────────────────
    server.registerTool("que_create_palette", {
        title: "Create palette",
        description: "Save a reusable colour / brightness palette.",
        inputSchema: { name: z.string().min(1).max(40), notes: z.string().optional(), ...LightArgs },
        annotations: WRITE
    }, guard(async (a) => {
        await que.request({ type: "palette.create", name: a.name, state: toState(a), ...(a.notes ? { notes: a.notes } : {}) });
        return ok(`Palette ${a.name} saved.`);
    }));
    server.registerTool("que_update_palette", {
        title: "Edit palette",
        description: "Rename a palette or change its values.",
        inputSchema: { paletteId: z.string(), name: z.string().min(1).max(40).optional(), ...LightArgs },
        annotations: EDIT
    }, guard(async (a) => {
        const state = toState(a);
        await que.request({ type: "palette.update", paletteId: a.paletteId, ...(a.name ? { name: a.name } : {}), ...(Object.keys(state).length ? { state } : {}) });
        return ok("Palette updated.");
    }));
    server.registerTool("que_delete_palette", {
        title: "Delete palette",
        description: "Delete a palette (the operator can Undo).",
        inputSchema: { paletteId: z.string() },
        annotations: DELETE
    }, guard(async ({ paletteId }) => {
        await que.request({ type: "palette.delete", paletteId });
        return ok("Palette deleted.");
    }));
    server.registerTool("que_create_fx", {
        title: "Create FX",
        description: "Save a new multi-track FX in the library (it does not start; the operator starts FX in QUE). Each track moves one parameter between min and max over periodSeconds: BRIGHTNESS 0–100, HUE 0–360, SATURATION 0–100, CT 2000–6500 K. With relative: true, a track moves around each lamp's scene value (e.g. brightness −10…+10 keeps a lamp at 40 % moving 30–50 % and one at 80 % moving 70–90 %). Spread offsets the lamps (wave, center out…). Optional tempo lock: one cycle = beats.",
        inputSchema: {
            name: z.string().min(1).max(40), notes: z.string().optional(),
            tracks: z.array(z.object({
                parameter: z.enum(["BRIGHTNESS", "HUE", "SATURATION", "CT"]),
                shape: z.enum(["SINE", "TRIANGLE", "SAW_UP", "SAW_DOWN", "SQUARE", "FLICKER"]).default("SINE"),
                min: z.number(), max: z.number(), periodSeconds: z.number().min(0.1).max(600),
                phaseDeg: z.number().min(0).max(360).optional(), mode: z.enum(["LOOP", "HOLD", "CLEAR", "RANDOM"]).optional(),
                relative: z.boolean().optional().describe("true = min/max are offsets added to each lamp's SCENE value (BRIGHTNESS ±100 %, HUE ±180°, SATURATION ±100 %, CT ±4500 K), so lamps keep their level and colour differences and one FX works on every colour. Lamps that are off in the scene stay off; a HUE track only moves coloured lamps, a CT track only white ones.")
            })).min(1).max(4),
            spread: z.object({ mode: z.enum(["NONE", "FORWARD", "REVERSE", "CENTER_OUT", "ALTERNATE"]), degrees: z.number().min(0).max(360) }).optional(),
            tempoBeats: z.number().min(0.25).max(64).optional().describe("Tempo lock: one cycle = this many beats of QUE's tempo. The operator sets the tempo with TAP on the DESK (que_get_tempo reads it); without a tempo the periods are used.")
        },
        annotations: WRITE
    }, guard(async (a) => {
        const spec = {
            tracks: a.tracks.map((t) => ({ parameter: t.parameter, shape: t.shape, min: t.min, max: t.max, periodMs: Math.round(t.periodSeconds * 1000), ...(t.phaseDeg !== undefined ? { phaseDeg: t.phaseDeg } : {}), ...(t.mode ? { mode: t.mode } : {}), ...(t.relative ? { relative: true } : {}) })),
            ...(a.spread ? { spread: a.spread } : {}), ...(a.tempoBeats ? { tempo: { beats: a.tempoBeats } } : {})
        };
        await que.connect();
        const before = new Set(st.presets.map((p) => p.id));
        await que.request({ type: "effectlib.create", name: a.name, effectType: "TRACKS", params: {}, spec, target: { fixtureIds: [], groupIds: [] }, ...(a.notes ? { notes: a.notes } : {}) });
        const p = await que.waitFor(() => st.presets.find((x) => !before.has(x.id)));
        return ok({ created: p ? { id: p.id, name: p.name } : a.name, next: "Attach it to scenes with que_set_scene_fx." });
    }));
    server.registerTool("que_update_fx", {
        title: "Edit FX",
        description: "Change a user-made FX in the library: name, notes, tracks, spread or tempo lock. Give only what changes; tracks replace all tracks. Scenes that already hold this FX keep their saved copy; set it again with que_set_scene_fx to use the new version.",
        inputSchema: {
            fxId: z.string(), name: z.string().min(1).max(40).optional(), notes: z.string().nullable().optional(),
            tracks: z.array(z.object({
                parameter: z.enum(["BRIGHTNESS", "HUE", "SATURATION", "CT"]),
                shape: z.enum(["SINE", "TRIANGLE", "SAW_UP", "SAW_DOWN", "SQUARE", "FLICKER"]).default("SINE"),
                min: z.number(), max: z.number(), periodSeconds: z.number().min(0.1).max(600),
                phaseDeg: z.number().min(0).max(360).optional(), mode: z.enum(["LOOP", "HOLD", "CLEAR", "RANDOM"]).optional(),
                relative: z.boolean().optional().describe("true = min/max are offsets added to each lamp's SCENE value (BRIGHTNESS ±100 %, HUE ±180°, SATURATION ±100 %, CT ±4500 K), so lamps keep their level and colour differences and one FX works on every colour. Lamps that are off in the scene stay off; a HUE track only moves coloured lamps, a CT track only white ones.")
            })).min(1).max(4).optional(),
            spread: z.object({ mode: z.enum(["NONE", "FORWARD", "REVERSE", "CENTER_OUT", "ALTERNATE"]), degrees: z.number().min(0).max(360) }).nullable().optional(),
            tempoBeats: z.number().min(0.25).max(64).nullable().optional().describe("Tempo lock in beats per cycle (TAP on the DESK sets the tempo); null removes the lock."),
            updateScenes: z.boolean().default(false).describe("Also refresh the saved copy of this FX in every scene that holds it (same lamps). Scenes otherwise keep the version they were saved with.")
        },
        annotations: EDIT
    }, guard(async (a) => {
        await que.connect();
        const cur = st.presets.find((p) => p.id === a.fxId);
        if (!cur)
            throw new QueError("VALIDATION_ERROR", "FX not found (que_list_fx).");
        if (cur.builtin)
            throw new QueError("VALIDATION_ERROR", "Built-in FX cannot be changed. Make your own with que_create_fx.");
        let spec;
        if (a.tracks || a.spread !== undefined || a.tempoBeats !== undefined) {
            if (!cur.spec && !a.tracks)
                throw new QueError("VALIDATION_ERROR", "This FX has no tracks; give tracks.");
            const base = cur.spec ?? { tracks: [] };
            const tracks = a.tracks ? a.tracks.map((t) => ({ parameter: t.parameter, shape: t.shape, min: t.min, max: t.max, periodMs: Math.round(t.periodSeconds * 1000), ...(t.phaseDeg !== undefined ? { phaseDeg: t.phaseDeg } : {}), ...(t.mode ? { mode: t.mode } : {}), ...(t.relative ? { relative: true } : {}) })) : base.tracks;
            const spread = a.spread === undefined ? base.spread : a.spread ?? undefined;
            const tempo = a.tempoBeats === undefined ? base.tempo : a.tempoBeats === null ? undefined : { beats: a.tempoBeats };
            spec = { tracks, ...(spread ? { spread } : {}), ...(tempo ? { tempo } : {}) };
        }
        await que.request({ type: "effectlib.update", presetId: a.fxId, ...(a.name ? { name: a.name } : {}), ...(a.notes !== undefined ? { notes: a.notes } : {}), ...(spec ? { spec } : {}) });
        let refreshed = 0;
        if (a.updateScenes) {
            for (const c of [...st.cues]) {
                const list = c.fx ?? [];
                if (!list.some((e) => e.presetId === a.fxId))
                    continue;
                await que.request({ type: "cue.fx", cueId: c.id, effects: list.map((e, i) => (e.presetId === a.fxId ? { presetId: a.fxId, target: { fixtureIds: e.fixtureIds } } : { keep: i })) });
                refreshed++;
            }
        }
        return ok(`FX ${a.name ?? cur.name} updated.${a.updateScenes ? ` Refreshed in ${refreshed} scene(s).` : ""}`);
    }));
    server.registerTool("que_delete_fx", {
        title: "Delete FX",
        description: "Delete a user-made FX from the library (built-in FX cannot be deleted).",
        inputSchema: { fxId: z.string() },
        annotations: DELETE
    }, guard(async ({ fxId }) => {
        await que.request({ type: "effectlib.delete", presetId: fxId });
        return ok("FX deleted.");
    }));
    // ── Sahne FX'leri, toplu sahne, cue listesi satırları (5a) ─────────────
    const FxOnScene = z.object({
        fxId: z.string().describe("FX id from que_list_fx (library or built-in)"),
        fixtureIds: z.array(z.string()).optional(), groupIds: z.array(z.string()).optional()
    }).describe("Which fixtures run it. Leave both out to use the FX's own target, or (if it has none) the fixtures that are on in the scene.");
    const toFx = (list) => list.map((f) => ({ presetId: f.fxId, ...(f.fixtureIds?.length || f.groupIds?.length ? { target: toTarget(f) } : {}) }));
    server.registerTool("que_set_scene_fx", {
        title: "Scene FX",
        description: "Save FX into a scene, without starting them: they run when the operator plays the scene (GO). Replaces the scene's FX; an empty list removes them. Several FX can run on different fixtures (e.g. a slow breathe on the back, a flicker on the front).",
        inputSchema: { sceneId: z.string(), fx: z.array(FxOnScene).max(16) },
        annotations: REPLACE
    }, guard(async ({ sceneId, fx }) => {
        await que.request({ type: "cue.fx", cueId: sceneId, effects: toFx(fx) });
        return ok(fx.length ? `Scene ${sceneName(sceneId)}: ${fx.length} FX saved. They start on GO.` : `Scene ${sceneName(sceneId)}: FX removed.`);
    }));
    server.registerTool("que_create_scenes", {
        title: "Create many scenes",
        description: "Make many scenes in one call (a whole song or setlist), without touching the lights. Each scene starts empty (or copied), then gets its values and FX. With addToCueList the scenes are also added as rows at the end of the cue list (or after afterRowId), in order. Up to 100 per call.",
        inputSchema: {
            scenes: z.array(z.object({
                number: z.string().max(16).optional(), name: z.string().min(1).max(64),
                fadeSeconds: z.number().min(0).max(600).optional(), notes: z.string().optional(), copyFromSceneId: z.string().optional(),
                levels: z.array(z.object({ ...Target, ...LightArgs })).max(200).optional(),
                looks: Looks.optional(),
                fx: z.array(FxOnScene).max(16).optional(),
                mode: z.enum(["HOLD", "FOLLOW"]).optional().describe("Cue list row mode (with addToCueList)"),
                followSeconds: z.number().min(0).max(600).optional(), trigger: z.string().optional()
            })).min(1).max(100),
            addToCueList: z.boolean().default(false),
            afterRowId: z.string().optional().describe("Insert the rows after this cue list row (default: at the end)")
        },
        annotations: WRITE
    }, guard(async ({ scenes, addToCueList, afterRowId }) => {
        await que.connect();
        const made = [];
        const rows = [];
        for (const [i, sc] of scenes.entries()) {
            const before = new Set(st.cues.map((c) => c.id));
            const fadeMs = secToMs(sc.fadeSeconds);
            try {
                await que.request({ type: "cue.create", name: sc.name, ...(sc.number ? { number: sc.number } : {}), ...(fadeMs !== undefined ? { fadeMs } : {}), ...(sc.notes ? { notes: sc.notes } : {}), ...(sc.copyFromSceneId ? { copyFrom: sc.copyFromSceneId } : {}) });
                const c = await que.waitFor(() => st.cues.find((x) => !before.has(x.id)));
                if (!c)
                    throw new QueError("TIMEOUT", "QUE did not show the new scene.");
                const entries = levelEntries(sc.levels, sc.looks);
                if (entries.length)
                    await que.request({ type: "cue.levels", cueId: c.id, entries });
                if (sc.fx?.length)
                    await que.request({ type: "cue.fx", cueId: c.id, effects: toFx(sc.fx) });
                made.push({ id: c.id, number: c.number, name: c.name });
                rows.push({ id: `row-${randomUUID()}`, cueId: c.id, mode: sc.mode ?? "HOLD", followDelayMs: secToMs(sc.followSeconds) ?? 0, ...(sc.trigger ? { trigger: sc.trigger } : {}) });
            }
            catch (e) {
                // Yarıda kalırsa ne yapıldığı söylenir; asistan kalan sahnelerle devam edebilir.
                throw new QueError("PARTIAL", `Stopped at scene ${i + 1} (${sc.name}): ${e instanceof Error ? e.message : String(e)}. Already made: ${made.map((m) => `${m.number} ${m.name} (${m.id})`).join(", ") || "none"}.`);
            }
        }
        if (addToCueList && rows.length)
            await que.request({ type: "cuestack.update", items: insertRows(st.stack?.items ?? [], rows, afterRowId) });
        return ok({ created: made, ...(addToCueList ? { addedRows: rows.length } : {}) });
    }));
    server.registerTool("que_add_cue_rows", {
        title: "Add cue list rows",
        description: "Insert rows into the cue list without touching the other rows: after afterRowId, or at the end. Each row plays a scene; HOLD waits for GO, FOLLOW starts by itself followSeconds after the previous row.",
        inputSchema: {
            afterRowId: z.string().optional().describe("Row id from que_get_cue_list; leave out to add at the end. Use \"start\" to add at the top."),
            rows: z.array(z.object({
                sceneId: z.string(), mode: z.enum(["HOLD", "FOLLOW"]).default("HOLD"),
                followSeconds: z.number().min(0).max(600).default(0), fadeSeconds: z.number().min(0).max(600).optional(),
                notes: z.string().optional(), trigger: z.string().optional()
            })).min(1).max(200)
        },
        annotations: WRITE
    }, guard(async ({ afterRowId, rows }) => {
        await que.connect();
        const add = rows.map((r) => {
            const fadeMs = secToMs(r.fadeSeconds);
            return { id: `row-${randomUUID()}`, cueId: r.sceneId, mode: r.mode, followDelayMs: secToMs(r.followSeconds) ?? 0,
                ...(fadeMs !== undefined ? { fadeMs } : {}), ...(r.notes ? { notes: r.notes } : {}), ...(r.trigger ? { trigger: r.trigger } : {}) };
        });
        await que.request({ type: "cuestack.update", items: insertRows(st.stack?.items ?? [], add, afterRowId) });
        return ok({ added: add.map((r) => ({ rowId: r.id, scene: sceneName(r.cueId) })) });
    }));
    server.registerTool("que_update_cue_row", {
        title: "Edit cue list row",
        description: "Change one cue list row (scene, HOLD/FOLLOW, follow time, fade override, notes, trigger). Other rows stay as they are. null clears fade, notes or trigger.",
        inputSchema: {
            rowId: z.string(), sceneId: z.string().optional(), mode: z.enum(["HOLD", "FOLLOW"]).optional(),
            followSeconds: z.number().min(0).max(600).optional(), fadeSeconds: z.number().min(0).max(600).nullable().optional(),
            notes: z.string().nullable().optional(), trigger: z.string().nullable().optional()
        },
        annotations: EDIT
    }, guard(async (a) => {
        await que.connect();
        const items = (st.stack?.items ?? []).map((x) => ({ ...x }));
        const row = items.find((x) => x.id === a.rowId);
        if (!row)
            throw new QueError("VALIDATION_ERROR", "Row not found (que_get_cue_list).");
        if (a.sceneId)
            row.cueId = a.sceneId;
        if (a.mode)
            row.mode = a.mode;
        if (a.followSeconds !== undefined)
            row.followDelayMs = secToMs(a.followSeconds) ?? 0;
        if (a.fadeSeconds === null)
            delete row.fadeMs;
        else if (a.fadeSeconds !== undefined)
            row.fadeMs = secToMs(a.fadeSeconds);
        if (a.notes === null)
            delete row.notes;
        else if (a.notes !== undefined)
            row.notes = a.notes;
        if (a.trigger === null)
            delete row.trigger;
        else if (a.trigger !== undefined)
            row.trigger = a.trigger;
        await que.request({ type: "cuestack.update", items });
        return ok(`Row updated: ${sceneName(row.cueId)}.`);
    }));
    // ── DESK (5a): düzen — fader seviyeleri ışıktır, asistan dokunmaz ─────
    server.registerTool("que_get_desk", {
        title: "DESK layout",
        description: "The DESK page: faders are the groups (one per group, named after the group; make or rename groups to shape them) plus the Master; buttons play a scene or an FX, FLASH (while held) or TOGGLE. auto = QUE fills the buttons itself (all scenes + your FX).",
        inputSchema: {},
        annotations: READ
    }, guard(async () => {
        await que.connect();
        const d = st.status?.desk;
        const presetName = (id) => st.presets.find((p) => p.id === id)?.name ?? id;
        return ok({
            faders: ["Master", ...st.groups.map((g) => g.name)],
            auto: d?.auto ?? true,
            buttons: (d?.buttons ?? []).map((b) => ({ buttonId: b.id, kind: b.kind, ref: b.ref, label: b.kind === "SCENE" ? sceneName(b.ref) : presetName(b.ref), mode: b.mode, ...(b.section ? { section: b.section } : {}) }))
        });
    }));
    server.registerTool("que_set_desk_buttons", {
        title: "Set DESK buttons",
        description: "Replace the DESK buttons, in order (buttons with the same section are shown together under that heading). Each plays a scene (ref = sceneId) or an FX (ref = fxId); FLASH = while held, TOGGLE = press on / press off. auto: true gives the layout back to QUE (all scenes + your FX). Fader levels are live light and stay with the operator.",
        inputSchema: {
            auto: z.boolean().default(false),
            buttons: z.array(z.object({ kind: z.enum(["SCENE", "FX"]), ref: z.string(), mode: z.enum(["FLASH", "TOGGLE"]).default("TOGGLE"), buttonId: z.string().optional(),
                section: z.string().max(40).optional().describe("Heading the button sits under on the DESK, e.g. CUE, FX, BPM FX") })).max(256).optional()
        },
        annotations: REPLACE
    }, guard(async ({ auto, buttons }) => {
        if (auto) {
            await que.request({ type: "desk.update", buttons: null });
            return ok("DESK buttons are automatic again.");
        }
        if (!buttons)
            throw new QueError("VALIDATION_ERROR", "Give buttons, or auto: true.");
        await que.request({ type: "desk.update", buttons: buttons.map((b) => ({ id: b.buttonId ?? `b-${randomUUID()}`, kind: b.kind, ref: b.ref, mode: b.mode, ...(b.section?.trim() ? { section: b.section.trim() } : {}) })) });
        return ok(`DESK: ${buttons.length} button(s).`);
    }));
    // ── Projeler (5a): yalnız QUE'nun proje klasöründe, adıyla ─────────────
    server.registerTool("que_list_projects", {
        title: "Shows",
        description: "The shows in QUE's project library: name, file name, and which one is open.",
        inputSchema: {},
        annotations: READ
    }, guard(async () => ok(await que.projects())));
    const waitShow = (name) => que.waitFor(() => (st.status?.project?.name === name ? true : undefined), 3000);
    server.registerTool("que_new_project", {
        title: "New show",
        description: "Make a new empty show in QUE's project library and open it. The open show is saved first. Lights do not change.",
        inputSchema: { name: z.string().min(1).max(80) },
        annotations: WRITE
    }, guard(async ({ name }) => {
        await que.request({ type: "file.new", name, saveCurrent: true });
        await waitShow(name.trim());
        return ok(`Show "${name}" is open and empty. The previous show was saved.`);
    }));
    server.registerTool("que_open_project", {
        title: "Open show",
        description: "Open another show from QUE's library by its name or file name (que_list_projects). The open show is saved first. Lights do not change.",
        inputSchema: { name: z.string().min(1).max(255) },
        annotations: WRITE
    }, guard(async ({ name }) => {
        await que.request({ type: "file.openNamed", name });
        await new Promise((r) => setTimeout(r, 300));
        return ok(`Opened. Now editing: ${st.status?.project?.name ?? name}. The previous show was saved.`);
    }));
    server.registerTool("que_save_as", {
        title: "Save show as",
        description: "Save the open show under a new name in QUE's library; from then on that copy is the open show.",
        inputSchema: { name: z.string().min(1).max(80) },
        annotations: WRITE
    }, guard(async ({ name }) => {
        await que.request({ type: "file.saveAs", name });
        return ok(`Saved as "${name}"; you are now editing it.`);
    }));
    // ── Kaydet ve PLOT çizimleri (Okan 14 Ara, BEA raporu) ──────────────
    server.registerTool("que_save", {
        title: "Save show",
        description: "Write the open show to its file in QUE's library (same as SAVE in QUE). que_overview.unsavedChanges says whether it is needed.",
        inputSchema: {},
        annotations: EDIT
    }, guard(async () => {
        await que.request({ type: "project.save" });
        return ok(`Saved ${st.project?.name ?? "the show"}.`);
    }));
    const Drawing = z.object({
        id: z.string().optional().describe("Existing drawing id to change; leave out for a new one"),
        type: z.enum(["rect", "circle", "triangle", "line", "text"]),
        x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0).max(1), h: z.number().min(0).max(1),
        rotation: z.number().min(-360).max(360).default(0), text: z.string().max(200).optional()
    }).describe("Same 0–1 plan coordinates as fixtures (0,0 top-left). x/y = top-left corner of the box; a line goes from (x,y) to (x+w, y+h).");
    server.registerTool("que_list_drawings", {
        title: "PLOT drawings",
        description: "The drawings on the PLOT under the fixtures: stage outline, set pieces, labels (id, type, x, y, w, h, rotation, text).",
        inputSchema: {},
        annotations: READ
    }, guard(async () => {
        await que.connect();
        return ok(st.shapes.map((d) => ({ id: d.id, type: d.kind, x: d.x, y: d.y, w: d.w, h: d.h, rotation: d.rotation, ...(d.text ? { text: d.text } : {}) })));
    }));
    server.registerTool("que_set_drawings", {
        title: "Draw on PLOT",
        description: "Add drawings to the PLOT, or change existing ones (give their id). Many at once. Drawings sit under the fixtures and never affect the lights.",
        inputSchema: { drawings: z.array(Drawing).min(1).max(300) },
        annotations: WRITE
    }, guard(async ({ drawings }) => {
        const set = drawings.map((d) => ({ id: d.id ?? `sh-${randomUUID()}`, kind: d.type, x: d.x, y: d.y, w: d.w, h: d.h, rotation: d.rotation, ...(d.text ? { text: d.text } : {}) }));
        await que.request({ type: "plot.shapes", set });
        return ok({ saved: set.map((d) => d.id) });
    }));
    server.registerTool("que_delete_drawings", {
        title: "Delete PLOT drawings",
        description: "Delete drawings from the PLOT by id, or all of them with all: true.",
        inputSchema: { ids: z.array(z.string()).max(300).optional(), all: z.boolean().optional() },
        annotations: DELETE
    }, guard(async ({ ids, all }) => {
        await que.connect();
        const remove = all ? st.shapes.map((d) => d.id) : ids ?? [];
        if (remove.length === 0)
            return ok("Nothing to delete.");
        await que.request({ type: "plot.shapes", remove });
        return ok(`Deleted ${remove.length} drawing(s).`);
    }));
    // ── Geri al ────────────────────────────────────────────────────────────
    server.registerTool("que_undo", {
        title: "Undo",
        description: "Undo the last design change in QUE (yours or the operator's; say which one you undid).",
        inputSchema: {},
        annotations: WRITE
    }, guard(async () => {
        await que.request({ type: "history.undo" });
        return ok("Undone.");
    }));
    server.registerTool("que_redo", {
        title: "Redo",
        description: "Redo the last undone design change.",
        inputSchema: {},
        annotations: WRITE
    }, guard(async () => {
        await que.request({ type: "history.redo" });
        return ok("Redone.");
    }));
}
/** Satırları listeye ekle: afterRowId'den sonra, "start" ise başa, yoksa sona. */
function insertRows(items, add, afterRowId) {
    const list = items.map((x) => ({ ...x }));
    if (afterRowId === "start")
        return [...add, ...list];
    if (afterRowId === undefined)
        return [...list, ...add];
    const at = list.findIndex((x) => x.id === afterRowId);
    if (at === -1)
        throw new QueError("VALIDATION_ERROR", "afterRowId not found (que_get_cue_list).");
    return [...list.slice(0, at + 1), ...add, ...list.slice(at + 1)];
}
//# sourceMappingURL=tools.js.map