import { createHook, sleep } from "workflow";
import { resumeHook } from "workflow/api";
import { sendNotification } from "web-push";
import { analyzeVideo, estimateDuration, transcribeClip } from "../website/gemini-analysis.mjs";
import { pushKeys, appOrigin, appPath } from "./job-input.mjs";

export async function retainResult(token, id, subscription, video) {
    "use workflow";
    const hook = createHook({ token });
    const result = await Promise.race([
        hook.then(value => value),
        sleep("2 hours").then(() => ({
            video, error: "서버 분석을 마치지 못했습니다. 영상을 다시 정리해 주세요.",
        })),
    ]);
    if (subscription) await notify(subscription, id, Boolean(result.error));
    return result;
}

export async function analyzeJob(input, resultToken) {
    "use workflow";
    const { video, key } = input;
    let text = input.text;
    let origin = input.origin || (text ? "정리에 사용한 대본" : "");
    let note = null;
    let warning = "";
    let error = "";
    if (!text) {
        const duration = input.duration || await getDuration(video, key);
        const interval = 480;
        const count = duration ? Math.ceil(duration / interval) : 1;
        const chunks = [];
        for (let index = 0; index < count; index++) {
            const clip = duration ? {
                start: index * interval,
                end: Math.min((index + 1) * interval, duration),
            } : null;
            const result = await transcribePart(video, key, clip);
            if (result.error) {
                warning = result.error;
                if (!input.summarize || result.status === 429 || result.status === 401 || result.status === 403) error = warning;
                break;
            }
            if (result.text) chunks.push(result.text);
        }
        text = chunks.join("\n");
        if (!text && !input.summarize && !error) error = "영상에서 전사할 음성을 찾지 못했습니다.";
        if (text) {
            origin = warning ? "Gemini 음성 전사 · 일부 구간" : duration && !input.duration
                ? "Gemini 음성 전사 · 추정 길이 기준" : "Gemini 음성 전사";
        }
    }
    if (input.summarize && !error) {
        const result = await summarizeText(video, key, input.length, input.focus, warning ? "" : text);
        note = result.note || null;
        error = result.error || "";
    }
    await deliverResult(resultToken, { video, note, transcript: text ? { text, origin } : null, warning, error });
}

function boundedFetch(url, init) {
    // A fallback to a second model must still fit within one function invocation.
    return fetch(url, { ...init, signal: AbortSignal.any([init.signal, AbortSignal.timeout(105000)].filter(Boolean)) });
}

function modelError(error, fallback) {
    const status = error.geminiStatus;
    if (status === 429) return "Gemini 사용 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.";
    if (status === 401 || status === 403) return "설정에서 Gemini API 키와 프로젝트 권한을 확인해 주세요.";
    return fallback;
}

async function getDuration(video, key) {
    "use step";
    return estimateDuration(video, key, boundedFetch);
}
getDuration.maxRetries = 0;

async function transcribePart(video, key, clip) {
    "use step";
    try {
        return { text: await transcribeClip(video, key, clip, undefined, boundedFetch) };
    } catch (error) {
        return { status: error.geminiStatus || 0, error: modelError(error, "음성 전사를 마치지 못했습니다.") };
    }
}
transcribePart.maxRetries = 1;

async function summarizeText(video, key, length, focus, text) {
    "use step";
    try {
        return { note: await analyzeVideo(video, key, length, focus, boundedFetch, undefined, undefined, text) };
    } catch (error) {
        return { error: modelError(error, "영상 분석을 마치지 못했습니다. 대본으로 다시 시도할 수 있습니다.") };
    }
}
summarizeText.maxRetries = 1;

async function deliverResult(token, result) {
    "use step";
    await resumeHook(token, result);
}

async function notify(subscription, id, failed) {
    "use step";
    const keys = pushKeys();
    if (!keys) return;
    try {
        await sendNotification(subscription, JSON.stringify({ id, failed }), {
            vapidDetails: { subject: appOrigin + appPath, ...keys },
            topic: id.replaceAll("-", ""), TTL: 86400, timeout: 8000,
        });
    } catch {
        // Results can still be collected from the app after a subscription expires.
    }
}
notify.maxRetries = 0;
