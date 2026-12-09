const databaseName = "videodeepread-jobs:" + new URL(".", import.meta.url).pathname;
const syncTag = "videodeepread-analysis";
let database;

async function transact(mode, operation) {
    if (!database) {
        database = new Promise((resolve, reject) => {
            const request = indexedDB.open(databaseName, 1);
            request.onupgradeneeded = () => request.result.createObjectStore("jobs");
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }
    const db = await database;
    return new Promise((resolve, reject) => {
        const transaction = db.transaction("jobs", mode);
        const store = transaction.objectStore("jobs");
        const request = store.get("active");
        let value;
        request.onsuccess = () => { value = operation(store, request.result); };
        transaction.oncomplete = () => resolve(value);
        transaction.onabort = () => reject(transaction.error);
    });
}

export function readJob() {
    return transact("readonly", (_, job) => job);
}

export function enqueueJob(input) {
    return transact("readwrite", (store, current) => {
        if (current) return false;
        store.put(input, "active");
        return true;
    });
}

export function replaceJob(job) {
    return transact("readwrite", (store, current) => {
        if (current?.id !== job.id) return false;
        store.put(job, "active");
        return true;
    });
}

export function removeJob(id) {
    return transact("readwrite", (store, job) => {
        if (job?.id === id) store.delete("active");
    });
}

export async function registerJobSync(registration) {
    try { await registration.sync?.register(syncTag); } catch { /* Foreground resume remains available. */ }
}

export function isJobSync(tag) { return tag === syncTag; }
const finished = job => job.stage === "done" || job.stage === "error";

export async function advanceJob(engine, suppliedKey, progress) {
    let job = await readJob();
    if (!job || job.remote || finished(job)) return "idle";
    const key = job.deviceKey || suppliedKey;
    if (!key) {
        progress();
        return "needs-key";
    }
    const started = Date.now();
    let estimated = job.estimated;
    let duration = job.duration;
    const text = () => job.text || job.chunks.filter(Boolean).join("\n");
    while (job && !finished(job)) {
        if (globalThis.navigator?.onLine === false) return "paused";
        if (job.stage === "prepare") {
            if (!duration && !job.text) {
                duration = await engine.estimateDuration(job.video, key);
                estimated = Boolean(duration);
            }
            job = { ...job, duration, estimated, stage: job.text ? "summary" : "transcribe" };
        } else if (job.stage === "transcribe") {
            const total = duration ? Math.ceil(duration / engine.clipSeconds) : 1;
            const end = Math.min((job.chunks.length + 1) * engine.clipSeconds, duration);
            const clip = duration ? { start: job.chunks.length * engine.clipSeconds, end } : null;
            try {
                const line = await engine.transcribeClip(job.video, key, clip);
                const chunks = [...job.chunks, line];
                job = { ...job, chunks };
                if (chunks.length === total) {
                    if (job.summarize) job.stage = "summary";
                    else if (text()) job.stage = "done";
                    else {
                        job.stage = "error";
                        job.error = "영상에서 전사할 발화를 찾지 못했습니다.";
                    }
                }
            } catch (error) {
                if (globalThis.navigator?.onLine === false) return "paused";
                job.warning = error.message;
                if (!job.summarize || [401, 403, 429].includes(error.geminiStatus)) {
                    job.stage = "error";
                    job.error = error.message;
                } else job.stage = "summary";
            }
        } else if (job.stage === "summary") {
            try {
                job.note = await engine.analyzeVideo(job.video, key, job.length, job.focus, job.warning ? "" : text());
                job.stage = "done";
            } catch (error) {
                if (globalThis.navigator?.onLine === false) return "paused";
                job.stage = "error";
                job.error = error.message;
            }
        }
        if (finished(job)) delete job.deviceKey;
        if (!await replaceJob(job)) return "idle";
        if (finished(job)) return { job };
        progress();
        // Give the browser a chance to schedule another event before its worker budget runs out.
        if (Date.now() - started > 70000) return "continue";
    }
    return "idle";
}
