# QUE Stage plugin

Design stage lighting in [QUE Stage](https://questageapp.com) by talking to your AI app. QUE Stage has no AI inside: this plugin is a connection that lets the AI app you already use (Claude, or ChatGPT on the desktop) work on the show open in QUE Stage on the same Mac. Describe a show in plain words and watch fixtures, groups, the stage plot, scenes, FX, DESK buttons and the cue list appear in QUE.

The assistant designs. It never runs the show: it cannot send anything to the lights, press GO, LIVE or BLACKOUT, patch lamps or change settings. Running the show stays with the operator.

Version 1.1.4.

## Requirements

- QUE Stage 1.1.1 or later for Mac ([App Store](https://apps.apple.com/app/id6815643874)). The AI assistant connection works without a subscription.
- macOS 13 or later. QUE Stage and your AI app must run on the same Mac.
- Node.js 18 or later. The plugin starts its small local server with `node`.

Where it runs: Claude Code, Claude Cowork (sessions on your Mac) and, once it is listed there, the ChatGPT desktop app. In an ordinary Claude Desktop chat, install the QUE Stage extension from QUE instead (Settings › AI assistant › Claude Desktop).

## Set up

1. In QUE Stage on your Mac, open **Settings › AI assistant** and switch it on. QUE shows a pairing code.
2. Install this plugin in your AI app. In Claude Code:

   ```
   /plugin install que-stage --marketplace questageapp/que-stage-plugin
   ```

   In Claude Cowork, add it from the plugin directory (or from this repository). For ChatGPT, see "Where it runs" above.
3. Ask something like "What's in my QUE show?". The first time, the assistant asks for the pairing code: type or paste the code shown in QUE (spaces and dashes are fine).

**NEW CODE** in QUE makes a fresh code at any time and disconnects the old one. Turning the AI assistant off in QUE ends the connection at once. You can also set the code in advance with the environment variable `QUE_PAIR_CODE`.

## What it can do

- Read the open show: overview, fixtures, groups, scenes and their levels, cue list, DESK, palettes, FX library, tempo, stage plot drawings, the list of shows.
- Create and edit fixtures, groups and their place on the stage plot; draw the stage outline and set pieces on the plot.
- Create scenes (empty or copied), write scene levels and save FX into a scene, without touching the lights.
- Build and edit the cue list: order, fade times, HOLD or FOLLOW, notes.
- Set up DESK buttons and headings, palettes and FX in the library, and preview the values an FX would give, without the lights.
- Open, create and save shows in QUE's library (the open show is saved first).
- Undo and Redo. Every change shows on QUE's screen with a note, and the operator can undo it.

## Tools (45)

All tools talk only to QUE Stage on this Mac. None of them reaches the lights.

### Read only

| Tool | Title | What it does |
|---|---|---|
| `que_pair` | Pair with QUE | Connect to QUE on this computer with the pairing code the user reads from QUE → Settings → AI assistant (the assistant must be turned on there). Use it when another tool says QUE is not paired or refused the code. Spaces and dashes in the code are fine. The code stays in memory only for this session; it is never saved to a file. Changes nothing in the show. |
| `que_overview` | Show overview | Start here. The open QUE show: name, counts, whether QUE is in SHOW (then you can only read), and how to work. Nothing you do reaches the lights; the operator presses GO in QUE to see a scene. |
| `que_list_fixtures` | Fixtures | All fixtures (the lights in the show): id, name, tags, type, colour ability, PLOT position (0–1, 0,0 = top-left = upstage left as drawn), LED strip cells, patched or not. |
| `que_list_groups` | Groups | Groups of fixtures (id, name, fixture names). |
| `que_list_scenes` | Scenes | Saved scenes (cues): id, number, name, fade seconds, notes, main colours, attached FX. Values per fixture: que_get_scene. For long shows use from/to (positions, 1 = first) or compact (id, number, name only). |
| `que_get_scene` | Scene values | The saved values of one scene, per fixture (on, brightness %, colour hue/saturation or white temperature K), and the FX saved in it. |
| `que_get_cue_list` | Cue list | The running order of the show: each row plays a scene. HOLD waits for GO; FOLLOW starts by itself after followSeconds. Optional fade override, notes and trigger (the line or moment the operator waits for). fromRow/toRow limit long lists. |
| `que_list_palettes` | Palettes | Saved colour / brightness palettes (id, name, values). |
| `que_list_fx` | FX library | FX in the library: id, name, built-in or yours, and a one-line summary of the tracks. userOnly hides the built-in FX; detail gives the full track definitions. |
| `que_get_tempo` | Tempo | QUE's current tempo (BPM) or null. The operator sets it with TAP on the DESK (or types a BPM). FX with a tempo lock (tempoBeats) follow it; without a tempo they use their own period. |
| `que_preview_fx` | Preview FX values | Read only: nothing reaches the lights. The values an FX would give each lamp at the given moments (seconds after it starts), on top of a scene (relative tracks move around that scene's values). Use it to check amplitudes before saving FX into scenes. |
| `que_get_desk` | DESK layout | The DESK page: faders are the groups (one per group, named after the group; make or rename groups to shape them) plus the Master; buttons play a scene or an FX, FLASH (while held) or TOGGLE. auto = QUE fills the buttons itself (all scenes + your FX). |
| `que_list_projects` | Shows | The shows in QUE's project library: name, file name, and which one is open. |
| `que_list_drawings` | PLOT drawings | The drawings on the PLOT under the fixtures: stage outline, set pieces, labels (id, type, x, y, w, h, rotation, text). |

### Change the design

| Tool | Title | What it does |
|---|---|---|
| `que_create_fixtures` | Create fixtures | Add fixtures to the design (not patched to any lamp; the operator patches them in QUE). Returns their ids. |
| `que_update_fixture` | Edit fixture | Rename a fixture, set its tags, type or notes. |
| `que_place_fixtures` | Place on PLOT | Set fixtures' positions on the PLOT (stage plan). x and y are 0–1 (0,0 top-left of the plan, 1,1 bottom-right). null removes the position. |
| `que_create_group` | Create group | Make a group of fixtures (e.g. FRONT, BACK, all RAMPs). Returns its id. |
| `que_update_group` | Edit group | Rename a group or replace its fixtures. |
| `que_create_scene` | Create scene | Make a new scene without touching the lights: empty (every patched fixture off) or a copy of another scene. Then fill it with que_set_scene_levels. Returns its id. |
| `que_set_scene_levels` | Write scene values | Write values into a saved scene, without touching the lights. Each entry targets fixtures and/or groups; only the fields you give change (others keep their value). Example: front group warm white 60 % → {groupIds:[front], brightness:60, temperatureK:2700}. Shorter: looks keyed by name, e.g. {"ÖN":{"k":2700,"b":60}}. |
| `que_update_scene` | Edit scene | Rename a scene, change its number, fade time or notes. |
| `que_create_palette` | Create palette | Save a reusable colour / brightness palette. |
| `que_update_palette` | Edit palette | Rename a palette or change its values. |
| `que_create_fx` | Create FX | Save a new multi-track FX in the library (it does not start; the operator starts FX in QUE). Each track moves one parameter between min and max over periodSeconds: BRIGHTNESS 0–100, HUE 0–360, SATURATION 0–100, CT 2000–6500 K. With relative: true, a track moves around each lamp's scene value (e.g. brightness −10…+10 keeps a lamp at 40 % moving 30–50 % and one at 80 % moving 70–90 %). Spread offsets the lamps (wave, center out…). Optional tempo lock: one cycle = beats. |
| `que_update_fx` | Edit FX | Change a user-made FX in the library: name, notes, tracks, spread or tempo lock. Give only what changes; tracks replace all tracks. Scenes that already hold this FX keep their saved copy; set it again with que_set_scene_fx to use the new version. |
| `que_create_scenes` | Create many scenes | Make many scenes in one call (a whole song or setlist), without touching the lights. Each scene starts empty (or copied), then gets its values and FX. With addToCueList the scenes are also added as rows at the end of the cue list (or after afterRowId), in order. Up to 100 per call. |
| `que_add_cue_rows` | Add cue list rows | Insert rows into the cue list without touching the other rows: after afterRowId, or at the end. Each row plays a scene; HOLD waits for GO, FOLLOW starts by itself followSeconds after the previous row. |
| `que_update_cue_row` | Edit cue list row | Change one cue list row (scene, HOLD/FOLLOW, follow time, fade override, notes, trigger). Other rows stay as they are. null clears fade, notes or trigger. |
| `que_new_project` | New show | Make a new empty show in QUE's project library and open it. The open show is saved first. Lights do not change. |
| `que_open_project` | Open show | Open another show from QUE's library by its name or file name (que_list_projects). The open show is saved first. Lights do not change. |
| `que_save_as` | Save show as | Save the open show under a new name in QUE's library; from then on that copy is the open show. |
| `que_save` | Save show | Write the open show to its file in QUE's library (same as SAVE in QUE). que_overview.unsavedChanges says whether it is needed. |
| `que_set_drawings` | Draw on PLOT | Add drawings to the PLOT, or change existing ones (give their id). Many at once. Drawings sit under the fixtures and never affect the lights. |
| `que_undo` | Undo | Undo the last design change in QUE (yours or the operator's; say which one you undid). |
| `que_redo` | Redo | Redo the last undone design change. |

### Delete, or replace a whole list

These remove something, or replace a whole list (items left out are removed). The operator can Undo each of them in QUE.

| Tool | Title | What it does |
|---|---|---|
| `que_delete_fixture` | Delete fixture | Remove a fixture from the design (the operator can Undo). |
| `que_delete_group` | Delete group | Delete a group (its fixtures stay; the operator can Undo). |
| `que_delete_scene` | Delete scene | Delete a saved scene (the operator can Undo). |
| `que_set_cue_list` | Set cue list | Replace the whole running order. Each row plays a scene; HOLD waits for the operator's GO, FOLLOW starts by itself followSeconds after the previous row. Read the current list first (que_get_cue_list) and send it back complete: rows you leave out are removed. Keep rowId for existing rows. |
| `que_delete_palette` | Delete palette | Delete a palette (the operator can Undo). |
| `que_delete_fx` | Delete FX | Delete a user-made FX from the library (built-in FX cannot be deleted). |
| `que_set_scene_fx` | Scene FX | Save FX into a scene, without starting them: they run when the operator plays the scene (GO). Replaces the scene's FX; an empty list removes them. Several FX can run on different fixtures (e.g. a slow breathe on the back, a flicker on the front). |
| `que_set_desk_buttons` | Set DESK buttons | Replace the DESK buttons, in order (buttons with the same section are shown together under that heading). Each plays a scene (ref = sceneId) or an FX (ref = fxId); FLASH = while held, TOGGLE = press on / press off. auto: true gives the layout back to QUE (all scenes + your FX). Fader levels are live light and stay with the operator. |
| `que_delete_drawings` | Delete PLOT drawings | Delete drawings from the PLOT by id, or all of them with all: true. |

## What it cannot do

- Send anything to the lights, or run GO, BACK, LIVE, BLACKOUT, RELEASE or FX playback.
- Patch lamps, or see Hue Bridge addresses, keys or device identifiers.
- Change QUE settings or subscriptions, or close, delete or rename show files.
- Write anything while QUE is in SHOW mode (it can still read).
- Connect from another computer: QUE accepts the AI assistant only from the Mac it runs on, and only with the pairing code.

## Privacy and data flow

- The server in this plugin runs on your Mac and connects only to QUE Stage at `ws://127.0.0.1:3000`. It makes no other network connections, sends nothing to the QUE Stage developer and contains no analytics.
- It reads and writes the lighting design of the show open in QUE: names of fixtures, groups, scenes and cues, light values, notes. It does not read files, contacts, location or anything outside QUE.
- The pairing code is kept in memory while the plugin runs and is never written to a file. If you type it in a chat, it becomes part of that conversation; it only works on this Mac, and NEW CODE in QUE replaces it at any time.
- What you type, and the show information your AI app reads to answer you, are handled by that app under its own terms (for Claude: Anthropic's; for ChatGPT: OpenAI's).
- Full policy: https://questageapp.com/privacy.html#ai

## What is in this repository

- `claude/`: the Claude plugin (this is the folder submitted to the Claude directory).
  - `.claude-plugin/plugin.json`, `.mcp.json`: the plugin definition. It starts `node server/index.js`.
  - `server/index.js`: the local MCP server as one readable (not minified) JavaScript file. It contains the QUE client and tools, plus the open-source MCP SDK, zod and ws (all MIT) with their license notices.
- `.claude-plugin/marketplace.json`: lets `/plugin install` find the plugin in `claude/`.
- `plugin.json`, `mcp.json`: the same plugin for the ChatGPT desktop app (runs locally, uses `claude/server/index.js`).

## Support

info@matukufilm.com · https://questageapp.com/ai.html

QUE Stage is an independent product. It is not affiliated with or endorsed by Anthropic, OpenAI or Signify. Philips Hue is a trademark of Signify.

## License

MIT, for this plugin only. The QUE Stage app is not open source.
