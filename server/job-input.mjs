import { createHash } from "node:crypto";
import { normalizeYouTube } from "../website/gemini-analysis.mjs";

export const appOrigin = process.env.VDR_APP_ORIGIN || "https://chopinkaka.github.io";
export const appPath = "/youtube-detail/";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const secretPattern = /^[a-f0-9]{64}$/u;

export function jobTokens(secret) {
    if (typeof secret !== "string" || !secretPattern.test(secret)) return null;
    const token = role => "vdr-" + createHash("sha256").update(role + ":" + secret).digest("hex");
    return { result: token("result"), analysis: token("analysis") };
}

export function pushKeys() {
    const { VDR_VAPID_PUBLIC, VDR_VAPID_PRIVATE } = process.env;
    return VDR_VAPID_PUBLIC && VDR_VAPID_PRIVATE ? { publicKey: VDR_VAPID_PUBLIC, privateKey: VDR_VAPID_PRIVATE } : null;
}

function pushSubscription(value) {
    if (value == null) return null;
    const endpoint = value.endpoint;
    if (typeof endpoint !== "string" || endpoint.length > 2048) throw new Error("앱 알림을 다시 허용해 주세요.");
    const url = new URL(endpoint);
    const host = url.hostname;
    const supported = host === "fcm.googleapis.com" || host === "updates.push.services.mozilla.com"
        || host === "web.push.apple.com" || host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com");
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash || !supported
        || !/^[A-Za-z0-9_-]{87}$/u.test(value.keys?.p256dh || "")
        || !/^[A-Za-z0-9_-]{22}$/u.test(value.keys?.auth || "")) {
        throw new Error("앱 알림을 다시 허용해 주세요.");
    }
    return { endpoint: url.href, keys: { p256dh: value.keys.p256dh, auth: value.keys.auth } };
}

export function validateSubmission(body) {
    if (!body || !uuid.test(body.id || "") || !jobTokens(body.secret)) throw new Error("작업 번호가 올바르지 않습니다.");
    const video = normalizeYouTube(body.video);
    if (typeof body.key !== "string" || !/^[A-Za-z0-9_-]{20,200}$/u.test(body.key)) {
        throw new Error("Gemini API 키 형식을 확인해 주세요.");
    }
    const duration = body.duration ?? null;
    if (duration !== null && (!Number.isSafeInteger(duration) || duration < 1 || duration > 10800)) {
        throw new Error("3시간 이하의 영상 길이를 입력해 주세요.");
    }
    const text = typeof body.text === "string" ? body.text : "";
    if (text.length > 350000) throw new Error("대본이 너무 깁니다. 나눠서 정리해 주세요.");
    return {
        id: body.id, secret: body.secret, subscription: pushSubscription(body.subscription),
        input: {
            video, key: body.key, duration, text,
            summarize: body.summarize !== false,
            origin: typeof body.origin === "string" ? body.origin.slice(0, 120) : "",
            length: ["간결하게", "균형 있게", "자세히"].includes(body.length) ? body.length : "균형 있게",
            focus: typeof body.focus === "string" ? body.focus.slice(0, 300) : "",
        },
    };
}
