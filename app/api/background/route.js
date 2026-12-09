import { getHookByToken, getRun, start } from "workflow/api";
import { HookConflictError, HookNotFoundError, RunExpiredError } from "workflow/errors";
import { appOrigin, jobTokens, pushKeys, validateSubmission } from "../../../server/job-input.mjs";
import { analyzeJob, retainResult } from "../../../server/video-workflows.mjs";

export const maxDuration = 60;

const headers = {
    "Access-Control-Allow-Origin": appOrigin,
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Cache-Control": "no-store",
    "Vary": "Origin",
};
const json = (data, status = 200) => Response.json(data, { status, headers });
const allowed = request => request.headers.get("Origin") === appOrigin;
const denied = () => json({ error: "VideoDeepRead 앱에서 요청해 주세요." }, 403);
const auth = request => jobTokens(request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/u)?.[1]);

export function OPTIONS(request) {
    return allowed(request) ? new Response(null, { status: 204, headers }) : denied();
}

async function readInput(request) {
    const reader = request.body?.getReader();
    if (!reader) throw new Error("작업 요청을 확인해 주세요.");
    const decoder = new TextDecoder();
    let size = 0;
    let body = "";
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 1200000) {
                await reader.cancel();
                throw new Error("대본이 너무 깁니다. 나눠서 정리해 주세요.");
            }
            body += decoder.decode(value, { stream: true });
        }
        return JSON.parse(body + decoder.decode());
    } finally {
        reader.releaseLock();
    }
}

async function verifyKey(key) {
    try {
        const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", {
            headers: { "x-goog-api-key": key }, redirect: "error", signal: AbortSignal.timeout(8000),
        });
        await response.body?.cancel().catch(() => {});
        if (response.ok) return null;
        if ([400, 401, 403].includes(response.status)) return [422, "Gemini API 키나 프로젝트 권한을 확인해 주세요."];
        if (response.status === 429) return [429, "Gemini 사용 한도에 도달했습니다."];
    } catch { /* A preflight failure is safe to retry. */ }
    return [424, "Gemini에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요."];
}

async function startOnce(workflow, args, options) {
    try {
        await start(workflow, args, options);
    } catch (error) {
        if (!HookConflictError.is(error)) throw error;
    }
}

export async function POST(request) {
    if (!allowed(request)) return denied();
    let job;
    try {
        job = validateSubmission(await readInput(request));
    } catch (error) {
        return json({ error: error instanceof SyntaxError ? "작업 입력을 확인해 주세요." : error.message }, 400);
    }
    const tokens = jobTokens(job.secret);
    try {
        if (await find(tokens.analysis)) return json({ accepted: true }, 202);
    } catch {
        return json({ error: "서버에서 작업 상태를 확인하지 못했습니다." }, 503);
    }
    const problem = await verifyKey(job.input.key);
    if (problem) return json({ error: problem[1] }, problem[0]);
    try {
        await startOnce(retainResult, [tokens.result, job.id, job.subscription, job.input.video], {
            hook: { token: tokens.result, minRetention: "2 days" },
        });
        await startOnce(analyzeJob, [job.input, tokens.result], {
            hook: { token: tokens.analysis, minRetention: "2 days" },
            experimental_retention: 0,
        });
        return json({ accepted: true }, 202);
    } catch {
        return json({ error: "작업 접수를 확인하지 못했습니다. 같은 작업으로 다시 확인할 수 있습니다." }, 503);
    }
}

async function find(token) {
    try {
        const hook = await getHookByToken(token);
        return getRun(hook.runId);
    } catch (error) {
        if (HookNotFoundError.is(error)) return null;
        throw error;
    }
}

export async function GET(request) {
    if (!allowed(request)) return denied();
    if (new URL(request.url).searchParams.has("config")) return json({ publicKey: pushKeys()?.publicKey || null });
    const tokens = auth(request);
    if (!tokens) return json({ state: "missing" }, 404);
    try {
        const result = await find(tokens.result);
        if (!result) return json({ state: "missing" }, 404);
        const status = await result.status;
        if (status === "completed") return json({ state: "completed", result: await result.returnValue });
        if (status === "running" || status === "pending") {
            const analysis = await find(tokens.analysis);
            return json({ state: analysis ? "running" : "not-accepted" });
        }
        return json({ state: "failed" });
    } catch (error) {
        if (RunExpiredError.is(error)) return json({ state: "missing" }, 404);
        return json({ error: "서버에서 작업 상태를 확인하지 못했습니다." }, 503);
    }
}

async function dispose(token, cancel) {
    const run = await find(token);
    if (!run) return true;
    if (cancel && ["running", "pending"].includes(await run.status)) await run.cancel();
    const result = await run.delete();
    return ["deleted", "already_deleted", "not_found", "not_created"].includes(result.outcome);
}

export async function DELETE(request) {
    if (!allowed(request)) return denied();
    const tokens = auth(request);
    if (!tokens) return json({ state: "missing" }, 404);
    const cancel = new URL(request.url).searchParams.has("cancel");
    try {
        if (cancel && !await dispose(tokens.analysis, true)) return json({ state: "pending" }, 503);
        if (!await dispose(tokens.result, cancel)) return json({ state: "pending" }, 503);
        return new Response(null, { status: 204, headers });
    } catch {
        return json({ error: "서버의 작업 정리를 확인하지 못했습니다." }, 503);
    }
}
