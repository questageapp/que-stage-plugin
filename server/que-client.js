import WebSocket from "ws";
import { PROTOCOL_VERSION } from "./protocol.js";
export class QueError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
export class QueClient {
    url;
    timeoutMs;
    state = { status: null, fixtures: [], cues: [], groups: [], palettes: [], stack: null, presets: [], project: null, shapes: [] };
    ws = null;
    ready = null;
    seq = 0;
    pending = new Map();
    /**
     * Eşleştirme kodu (D1, 15 Ara): ortam değişkeninden gelebilir ya da sohbette que_pair ile verilir.
     * Yalnız bellekte tutulur; hiçbir dosyaya, loga ya da araç cevabına yazılmaz. Program kapanınca gider.
     */
    pairCode;
    constructor(url, pairCode = "", timeoutMs = 8000) {
        this.url = url;
        this.timeoutMs = timeoutMs;
        this.pairCode = normalizePairCode(pairCode);
    }
    /** Bir kod var mı (doğru olup olmadığını yalnız QUE bilir). */
    get hasCode() {
        return this.pairCode !== "";
    }
    /** Yeni kod: varsa eski bağlantı kapanır, bir sonraki istek yeni kodla bağlanır. */
    setPairCode(code) {
        this.pairCode = normalizePairCode(code);
        this.ws?.close();
        this.ws = null;
        this.ready = null;
    }
    /** Bağlı değilse bağlanır (QUE kapanıp açılırsa bir sonraki araç çağrısında kendiliğinden yeniden bağlanır). */
    connect() {
        if (this.ready && this.ws?.readyState === WebSocket.OPEN)
            return this.ready;
        if (!this.pairCode)
            return Promise.reject(new QueError("NOT_PAIRED", NOT_PAIRED));
        this.ready = new Promise((resolve, reject) => {
            const ws = new WebSocket(this.url);
            this.ws = ws;
            let helloDone = false;
            const fail = (e) => { if (!helloDone)
                reject(e); };
            ws.on("error", () => fail(new QueError("QUE_NOT_RUNNING", `Cannot reach QUE at ${this.url}. Is QUE open on this Mac?`)));
            ws.on("close", () => {
                fail(new QueError("QUE_CLOSED", "QUE closed the connection."));
                this.ready = null;
                for (const [, p] of this.pending) {
                    clearTimeout(p.timer);
                    p.reject(new QueError("QUE_CLOSED", "QUE closed the connection."));
                }
                this.pending.clear();
            });
            ws.on("open", () => ws.send(JSON.stringify({ type: "hello", protocolVersion: PROTOCOL_VERSION, client: "mcp", pairCode: this.pairCode })));
            ws.on("message", (data) => {
                let m;
                try {
                    m = JSON.parse(String(data));
                }
                catch {
                    return;
                }
                this.absorb(m);
                // Bağlantı paketinin son mesajı "plot": o gelince durum tam.
                if (!helloDone && m.type === "plot") {
                    helloDone = true;
                    resolve();
                }
                if (!helloDone && m.type === "error") {
                    helloDone = true;
                    // Ret: kod yanlış, NEW CODE ile değişmiş ya da asistan kapalı. Kodu unut; asistan kullanıcıdan yenisini ister.
                    if (m.code === "MCP_REFUSED")
                        this.pairCode = "";
                    reject(new QueError(m.code, m.code === "MCP_REFUSED"
                        ? "QUE refused the pairing code. Ask the user to turn on QUE → Settings → AI assistant and tell you the pairing code shown there (it changes only with NEW CODE), then call que_pair with it."
                        : m.message));
                }
            });
        });
        return this.ready;
    }
    close() {
        this.ws?.close();
    }
    /** Sunucunun yayınladığı son durumu sakla. */
    absorb(m) {
        switch (m.type) {
            case "status":
                this.state.status = m.status;
                break;
            case "fixtures":
                this.state.fixtures = m.fixtures;
                break;
            case "cues":
                this.state.cues = m.cues;
                break;
            case "groups":
                this.state.groups = m.groups;
                break;
            case "palettes":
                this.state.palettes = m.palettes;
                break;
            case "cuestack":
                this.state.stack = m.stack;
                break;
            case "effectlib":
                this.state.presets = m.presets;
                break;
            case "project":
                this.state.project = m.project;
                break;
            case "plot":
                this.state.shapes = m.shapes;
                break;
            case "fixture.state": {
                const f = this.state.fixtures.find((x) => x.id === m.fixtureId);
                if (f)
                    f.desiredState = m.desiredState;
                break;
            }
            default: break;
        }
        const rid = m.requestId;
        if (rid && this.pending.has(rid)) {
            const p = this.pending.get(rid);
            this.pending.delete(rid);
            clearTimeout(p.timer);
            if (m.type === "error")
                p.reject(new QueError(m.code, friendly(m.code, m.message)));
            else
                p.resolve(m);
        }
    }
    /** Bir istek gönder; sunucunun onayını (ack ya da yanıt) bekle. Ret ya da hata → QueError. */
    async request(msg) {
        await this.connect();
        const requestId = `mcp-${++this.seq}`;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(requestId);
                reject(new QueError("TIMEOUT", "QUE did not answer in time."));
            }, this.timeoutMs);
            this.pending.set(requestId, { resolve, reject, timer });
            this.ws.send(JSON.stringify({ ...msg, requestId }));
        });
    }
    /** Bir sahnenin kayıtlı değerleri (fixture kimliği → değer). */
    async sceneLevels(cueId) {
        const r = await this.request({ type: "cue.read", cueId });
        return r.type === "cue.detail" ? r.levels : {};
    }
    /** Sahnenin değerleri + kayıtlı FX'leri (5a). */
    async sceneDetail(cueId) {
        const r = await this.request({ type: "cue.read", cueId });
        return r.type === "cue.detail" ? { levels: r.levels, effects: r.effects ?? [] } : { levels: {}, effects: [] };
    }
    /** FX önizleme (salt okuma): verilen anlarda fixture başına değer. */
    async previewFx(presetId, atMs, sceneId, target) {
        const r = await this.request({ type: "fx.preview", presetId, atMs, ...(sceneId ? { sceneId } : {}), ...(target ? { target } : {}) });
        return r.type === "fx.preview.result" ? r.frames : [];
    }
    /** Proje kütüphanesi (ad + dosya adı; klasör yolu gelmez). */
    async projects() {
        const r = await this.request({ type: "project.list" });
        return r.type === "projects" ? r.projects : [];
    }
    /** Yayınlar ack'ten hemen sonra da gelebilir: yeni öğeyi kısa bir süre bekleyerek bul. */
    async waitFor(find, ms = 1000) {
        const until = Date.now() + ms;
        for (;;) {
            const v = find();
            if (v !== undefined || Date.now() > until)
                return v;
            await new Promise((r) => setTimeout(r, 25));
        }
    }
}
const NOT_PAIRED = "Not paired with QUE yet. Ask the user for the pairing code shown in QUE → Settings → AI assistant (turn the assistant on there), then call que_pair with it.";
/** Kod alfabesi QUE'daki newPairCode ile aynı: karışan harfler (I, O, 0, 1) yok. */
export const PAIR_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/;
/** Kullanıcının söylediği biçimi sadeleştir: boşluk, tire, nokta gider; harf büyüklüğü önemsiz. */
export function normalizePairCode(code) {
    return code.replace(/[\s\-_.·]/g, "").toUpperCase();
}
/** Sunucu hatalarını asistanın kullanıcıya açıklayabileceği cümlelere çevir. */
function friendly(code, message) {
    if (code === "ROLE_BLOCK")
        return "QUE did not allow this. The AI assistant can only edit the design (never the lights), and nothing while QUE is in SHOW.";
    return message;
}
//# sourceMappingURL=que-client.js.map