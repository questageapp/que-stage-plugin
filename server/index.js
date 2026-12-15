#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { QueClient } from "./que-client.js";
import { registerTools } from "./tools.js";
/**
 * QUE Stage MCP (1.1). Claude Desktop (ya da başka bir MCP istemcisi) bu programı başlatır;
 * program da Mac'te açık olan QUE'ya bağlanır. Ayarlar:
 *   QUE_PAIR_CODE  QUE → Settings → AI assistant'taki eşleştirme kodu (isteğe bağlı: yoksa asistan
 *                  kodu sohbette kullanıcıdan ister ve que_pair aracıyla verir; kod yalnız bellekte kalır)
 *   QUE_URL        varsayılan ws://127.0.0.1:3000/ws (QUE Mac uygulaması)
 * stdout MCP protokolüne ayrıldığı için bilgi mesajları stderr'e yazılır.
 */
// Boş bırakılmış eklenti ayarı bazı uygulamalarda "${user_config.pair_code}" diye ham gelir: kod yok say.
const rawCode = (process.env["QUE_PAIR_CODE"] ?? "").trim();
const pairCode = rawCode.startsWith("${") ? "" : rawCode;
const url = process.env["QUE_URL"] ?? "ws://127.0.0.1:3000/ws";
const server = new McpServer({ name: "que-stage", version: "1.1.4" }, {
    instructions: "QUE Stage is a stage lighting app for Philips Hue. Through these tools you help design the show: fixtures, groups, " +
        "PLOT positions, scenes, the cue list, palettes and FX. You never control the lights: the operator presses GO in QUE. " +
        "If a tool says QUE is not paired, ask the user for the pairing code shown in QUE → Settings → AI assistant and call que_pair with it. " +
        "Call que_overview first. Talk about fixtures and scenes by name. Each change appears in QUE immediately and can be undone."
});
const que = new QueClient(url, pairCode);
registerTools(server, que);
if (!pairCode)
    process.stderr.write("QUE MCP: no pairing code yet — the assistant will ask for it in the chat (que_pair).\n");
await server.connect(new StdioServerTransport());
process.stderr.write(`QUE MCP ready (QUE at ${url}).\n`);
//# sourceMappingURL=index.js.map