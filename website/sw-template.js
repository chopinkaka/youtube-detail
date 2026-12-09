import { advanceJob, readJob, isJobSync, registerJobSync } from "./background-jobs.mjs?v=__JOBS_VERSION__";
import { analyzeVideo, clipSeconds, estimateDuration, transcribeClip } from "./gemini-analysis.mjs?v=__ANALYSIS_VERSION__";

const root = new URL("./", self.location.href);
const cacheName = "videodeepread-shell:" + root.pathname + ":__SHELL_VERSION__";
const cachePrefix = "videodeepread-shell:" + root.pathname + ":";
const shell = __SHELL_FILES__.map(path => new URL(path, root).href);
const index = new URL("index.html", root).href;

self.addEventListener("install", event => {
    event.waitUntil((async () => {
        const cache = await caches.open(cacheName);
        await cache.addAll(shell.map(url => new Request(url, { cache: "reload" })));
    })());
});

self.addEventListener("activate", event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName)
            .map(key => caches.delete(key)));
        await self.clients.claim();
    })());
});

self.addEventListener("fetch", event => {
    const request = event.request;
    if (request.method !== "GET") return;
    const url = new URL(request.url);
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return;

    if (request.mode === "navigate" && (url.pathname === root.pathname || url.pathname === new URL(index).pathname)) {
        event.respondWith((async () => {
            try {
                const response = await fetch(request);
                if (response.ok) return response;
            } catch {
                // Use the matching installed app shell when the network is unavailable.
            }
            return (await caches.open(cacheName)).match(index);
        })());
    } else if (shell.includes(url.href)) {
        event.respondWith((async () => (await (await caches.open(cacheName)).match(request)) || fetch(request))());
    }
});

let work;
let temporary;
let controller;
let workingId;

async function appWindows() {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    return windows.filter(client => {
        const url = new URL(client.url);
        return url.origin === root.origin && url.pathname.startsWith(root.pathname);
    });
}

async function publishJobUpdate() {
    for (const client of await appWindows()) client.postMessage({ type: "job-update" });
}

function runJob() {
    if (work) return work;
    work = (async () => {
        const job = await readJob();
        if (!job) return;
        workingId = job.id;
        controller = new AbortController();
        const request = (url, init) => fetch(url, {
            ...init,
            signal: AbortSignal.any([init.signal, controller.signal, AbortSignal.timeout(100000)].filter(Boolean)),
        });
        const engine = {
            clipSeconds,
            estimateDuration: (video, key) => estimateDuration(video, key, request),
            transcribeClip: (video, key, clip) => transcribeClip(video, key, clip, undefined, request),
            analyzeVideo: (video, key, length, focus, text) =>
                analyzeVideo(video, key, length, focus, request, undefined, undefined, text),
        };
        const key = temporary?.id === job.id ? temporary.key : undefined;
        const outcome = await advanceJob(engine, key, () => { void publishJobUpdate(); });
        if (outcome?.job) {
            const result = outcome.job;
            if (temporary?.id === result.id) temporary = null;
            if (result.notify) {
                try {
                    await self.registration.showNotification(
                        result.stage === "done" ? "영상 작업이 끝났어요" : "영상 작업을 확인해 주세요",
                        {
                            body: result.stage === "done" ? "탭해서 결과를 열 수 있어요." : "탭해서 작업 상태를 확인하세요.",
                            icon: new URL("icon-192.png", root).href,
                            tag: "videodeepread:" + result.id,
                            data: { id: result.id },
                        },
                    );
                } catch { /* The browser can revoke notification permission during a job. */ }
            }
        } else if (outcome === "continue" || outcome === "paused") {
            await registerJobSync(self.registration);
        }
        await publishJobUpdate();
    })().finally(() => {
        work = null;
        controller = null;
        workingId = null;
    });
    return work;
}

self.addEventListener("message", event => {
    const message = event.data;
    if (message?.type === "job-capability" || message?.type === "remote-job-capability") {
        event.ports[0]?.postMessage(true);
    } else if (message?.type === "job-enable-update") {
        event.waitUntil(self.skipWaiting());
    } else if (message?.type === "job-wake") {
        if (typeof message.key === "string" && message.key) temporary = { id: message.id, key: message.key };
        event.waitUntil(runJob());
    } else if (message?.type === "job-canceled") {
        if (temporary?.id === message.id) temporary = null;
        if (workingId === message.id) controller?.abort();
    }
});

self.addEventListener("sync", event => {
    if (isJobSync(event.tag)) event.waitUntil(runJob());
});

self.addEventListener("push", event => {
    let data;
    try { data = event.data?.json(); } catch { return; }
    if (!data || typeof data.id !== "string" || !/^[a-f0-9-]{36}$/u.test(data.id)) return;
    event.waitUntil((async () => {
        await self.registration.showNotification(
            data.failed ? "영상 작업을 확인해 주세요" : "영상 작업이 끝났어요",
            {
                body: data.failed ? "탭해서 작업 상태를 확인하세요." : "탭해서 결과를 열 수 있어요.",
                icon: new URL("icon-192.png", root).href,
                tag: "videodeepread:" + data.id,
                data: { id: data.id },
            },
        );
        await publishJobUpdate();
    })());
});

self.addEventListener("notificationclick", event => {
    const id = event.notification.data?.id;
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/u.test(id)) return;
    event.notification.close();
    event.waitUntil((async () => {
        const clients = await appWindows();
        if (clients.length) {
            await clients[0].focus();
            clients[0].postMessage({ type: "job-open", id });
        } else {
            const url = new URL(root);
            url.searchParams.set("background", id);
            await self.clients.openWindow(url.href);
        }
    })());
});
