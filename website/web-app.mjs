import { readJob, enqueueJob, removeJob, replaceJob, registerJobSync } from "./background-jobs.mjs";

import { analyzeVideo, clipSeconds, estimateDuration, maxDuration, normalizeYouTube, parseDuration, sleep, timeLabel, transcribeVideo, validateNote } from "./gemini-analysis.mjs";

export { analyzeVideo, clipSeconds, estimateDuration, normalizeYouTube, parseDuration, transcribeClip, transcribeVideo, validateNote } from "./gemini-analysis.mjs";

export function transcriptRows(text) {
    const rows = [];
    let pending = null;
    for (const line of text.split(/\r?\n/)) {
        const value = line.trim();
        if (!value) continue;
        const match = value.match(/^\[?((?:\d+:)?\d+:[0-5]\d)\]?(?:\s+|$)(.*)$/u);
        if (match) {
            pending = match[1].split(":").reduce((n, unit) => n * 60 + Number(unit), 0);
            if (match[2]) {
                rows.push({ time: pending, text: match[2] });
                pending = null;
            }
        } else {
            rows.push({ time: pending, text: value });
            pending = null;
        }
    }
    return rows;
}

export function noteFileName(note, extension) {
    for (const title of [note.shortTitle, note.title, "영상 핵심 노트"]) {
        if (typeof title !== "string") continue;
        const clean = title.normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ")
            .replace(/\s+/gu, " ").trim();
        const name = Array.from(clean).slice(0, 48).join("").replace(/^[. ]+|[. ]+$/gu, "");
        if (!name) continue;
        const reserved = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name);
        return (reserved ? "_" : "") + name + "." + extension;
    }
}

function formatNote(note, url, markdown) {
    const lines = [markdown ? "# " + note.title : note.title, "", note.takeaway, "", "원본 영상: " + url, ""];
    for (const section of note.sections) {
        lines.push(markdown ? "## " + section.title : section.title, "");
        for (const point of section.points) {
            lines.push(markdown ? "**" + point.heading + "**" : point.heading, "", point.body, "");
            if (point.time !== null) {
                const label = "영상 " + timeLabel(point.time);
                const link = url + "&t=" + point.time + "s";
                lines.push(markdown ? "[" + label + "](" + link + ")" : label + " · " + link, "");
            }
        }
    }
    if (note.caveat) lines.push(note.caveat, "");
    return lines.join("\n");
}

export function noteMarkdown(note, url) {
    return formatNote(note, url, true);
}

export function noteHtml(note, url) {
    const source = normalizeYouTube(url);
    const escape = value => String(value).replace(/[&<>"']/g, char => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
    const sections = note.sections.map(section => {
        const points = section.points.map(point => {
            const timestamp = point.time === null ? "" :
                '<a class="time" href="' + escape(source + "&t=" + point.time + "s") + '">영상 ' + timeLabel(point.time) + '</a>';
            return '<div class="point"><h3>' + escape(point.heading) + '</h3><p>' + escape(point.body) + '</p>' + timestamp + '</div>';
        }).join("");
        return '<section><h2>' + escape(section.title) + '</h2>' + points + '</section>';
    }).join("");
    const caveat = note.caveat ? '<p class="caveat">' + escape(note.caveat) + '</p>' : "";
    return '<!doctype html><html lang="ko"><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; base-uri &#39;none&#39;; form-action &#39;none&#39;">' +
        '<title>' + escape(note.title) + '</title><style>' +
        'body{font:16px/1.7 system-ui,sans-serif;margin:0;background:#f8f9f4;color:#172e29;word-break:keep-all;overflow-wrap:anywhere}' +
        'main{max-width:760px;margin:0 auto;padding:40px 24px}h1{font-size:clamp(26px,5vw,40px);line-height:1.25;margin:12px 0 20px}' +
        'a{color:#125948}.lead{background:#e9f3eb;padding:14px 16px;border-radius:12px}.caveat,.time{font-size:14px;color:#4d6259}' +
        'section{border-top:1px solid #d5e1d7;margin-top:26px;padding-top:12px}h2{font-size:23px}h3{font-size:17px;margin:0}' +
        '.point{margin:14px 0}p{margin:5px 0;white-space:pre-wrap}@media print{body{background:#fff}main{max-width:none;padding:0}' +
        '.point{break-inside:avoid}h1,h2,h3{break-after:avoid-page}.lead{padding:6px 0}}' +
        '</style></head><body><main><a href="' + escape(source) + '">원본 영상 보기</a><h1>' +
        escape(note.title) + '</h1><p class="lead">' + escape(note.takeaway) + '</p>' +
        caveat + sections + '</main></body></html>';
}

const keyStorage = "youtube-detail:gemini-key";

function readKey() {
    try {
        return localStorage.getItem(keyStorage) || "";
    } catch {
        return "";
    }
}

function setupInstall() {
    const install = document.getElementById("install-app");
    const offline = document.getElementById("offline-status");
    let prompt;
    const updateConnection = () => { offline.hidden = navigator.onLine; };
    updateConnection();
    window.addEventListener("online", updateConnection);
    window.addEventListener("offline", updateConnection);

    window.addEventListener("beforeinstallprompt", event => {
        event.preventDefault();
        prompt = event;
        install.hidden = false;
    });
    install.onclick = async () => {
        if (!prompt) return;
        const current = prompt;
        prompt = null;
        install.hidden = true;
        try {
            await current.prompt();
        } catch {
            // The browser menu remains available if the install dialog could not open.
        }
    };
    window.addEventListener("appinstalled", () => {
        prompt = null;
        install.hidden = true;
    });
    if ("serviceWorker" in navigator) {
        navigator.serviceWorker.register(new URL("./sw.js", import.meta.url), { type: "module", updateViaCache: "none" }).catch(error => {
            console.warn("Offline app registration failed", error);
        });
    }
}

let libraryDatabase;
async function libraryStore(mode, operation) {
    if (!libraryDatabase) {
        libraryDatabase = new Promise((resolve, reject) => {
            const request = indexedDB.open("videodeepread:" + new URL(".", import.meta.url).pathname, 1);
            request.onupgradeneeded = () => request.result.createObjectStore("videos", { keyPath: "video" });
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }
    const database = await libraryDatabase;
    return new Promise((resolve, reject) => {
        const transaction = database.transaction("videos", mode);
        const request = operation(transaction.objectStore("videos"));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error);
    });
}

function startPage() {
    const byId = id => document.getElementById(id);
    const form = byId("analysis");
    const status = byId("status");
    const run = byId("run");
    const address = byId("youtube");
    const slide = byId("slide");
    const tabs = Array.from(document.querySelectorAll("[data-tab]"));
    const panels = Array.from(document.querySelectorAll("[data-panel]"));
    const viewButtons = Array.from(document.querySelectorAll("[data-result-view]"));
    let video, note, transcript, busy = false, tab = "home", resultView = "note", card = 0;

    const keyInput = byId("key");
    const rememberKey = byId("remember-key");
    const forgetKey = byId("forget-key");
    const keyStatus = byId("key-status");
    let savedKey = readKey();

    function showKeyState() {
        byId("key-entry").hidden = Boolean(savedKey);
        byId("saved-key").hidden = !savedKey;
        keyInput.disabled = Boolean(savedKey);
    }

    function showKeyMessage(message) {
        keyStatus.textContent = message;
        keyStatus.hidden = !message;
    }

    function rememberSuccessfulKey(key) {
        if (savedKey || !rememberKey.checked || keyInput.value.trim() !== key) return;
        try {
            localStorage.setItem(keyStorage, key);
            savedKey = key;
            keyInput.value = "";
            showKeyState();
        } catch {
            showKeyMessage("이 기기에 키를 저장하지 못했습니다.");
        }
    }

    showKeyState();
    forgetKey.onclick = () => {
        try {
            localStorage.removeItem(keyStorage);
            if (activeBackground?.deviceKey) {
                const id = activeBackground.id;
                void (async () => {
                    await removeJob(id);
                    const registration = await navigator.serviceWorker.getRegistration();
                    registration?.active?.postMessage({ type: "job-canceled", id });
                    await refreshBackground();
                })().catch(() => showKeyMessage("백그라운드 작업에 남은 키를 지우려면 작업을 중지해 주세요."));
            }
            savedKey = "";
            keyInput.value = "";
            showKeyState();
            showKeyMessage("저장된 키를 지웠습니다.");
            keyInput.focus();
        } catch {
            showKeyMessage("저장된 키를 지우지 못했습니다.");
        }
    };
    window.addEventListener("storage", event => {
        if (event.key !== keyStorage && event.key !== null) return;
        savedKey = readKey();
        keyInput.value = "";
        showKeyMessage("");
        showKeyState();
    });

    function message(text, error = false) {
        status.toggleAttribute("data-error", error);
        status.textContent = text;
    }

    function element(tag, text, css) {
        const node = document.createElement(tag);
        node.textContent = text;
        if (css) node.className = css;
        return node;
    }

    function navigate(next) {
        tab = next;
        for (const panel of panels) panel.hidden = panel.dataset.panel !== tab;
        for (const button of tabs) {
            if (button.dataset.tab === tab) button.setAttribute("aria-current", "page");
            else button.removeAttribute("aria-current");
        }
        if (tab === "library") refreshLibrary();
        window.scrollTo(0, 0);
    }

    for (const button of tabs) {
        button.onclick = () => {
            if (button.dataset.tab === "transcript" && !video && address.value.trim()) {
                try { selectVideo(normalizeYouTube(address.value)); } catch { /* Keep the empty state. */ }
            }
            navigate(button.dataset.tab);
        };
    }

    function stamp(seconds, label = timeLabel(seconds)) {
        const link = element("a", label, "stamp");
        link.href = video + "&t=" + seconds + "s";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        return link;
    }

    function sectionView(section, showTitle = true) {
        const topic = element("article", "", "topic");
        if (showTitle) topic.append(element("h3", section.title));
        for (const point of section.points) {
            const block = element("div", "", "point");
            block.append(element("strong", point.heading), element("p", point.body));
            if (point.time !== null) block.append(stamp(point.time, `영상 ${timeLabel(point.time)} ↗`));
            topic.append(block);
        }
        return topic;
    }

    function setResultView(view) {
        resultView = view;
        for (const button of viewButtons) {
            button.setAttribute("aria-pressed", String(button.dataset.resultView === view));
        }
        byId("note-content").hidden = !note || view !== "note";
        byId("deck-content").hidden = !note || view !== "card";
        if (note && view === "card") renderCard();
    }

    for (const button of viewButtons) {
        button.onclick = () => setResultView(button.dataset.resultView);
    }

    function renderResults() {
        byId("empty-results").hidden = Boolean(note);
        byId("copy-note").hidden = !note;
        byId("copy-status").hidden = true;
        byId("copy-text").hidden = true;
        setResultView(resultView);
        const sample = byId("sample");
        if (sample) sample.hidden = Boolean(note);
        if (!note) return;
        byId("result-title").textContent = note.title;
        const content = [element("p", note.takeaway, "takeaway")];
        if (note.caveat) content.push(element("p", note.caveat, "note"));
        byId("reading").replaceChildren(...content, ...note.sections.map(section => sectionView(section)));
    }

    function renderCard() {
        const cover = card === 0;
        const section = cover ? null : note.sections[card - 1];
        const title = element("h2", cover ? note.title : section.title, "deck-title");
        title.id = "slide-title";
        title.tabIndex = -1;
        const kicker = element("p", cover ? "영상 깊이 읽기" : String(card).padStart(2, "0"), "deck-kicker");
        const content = [kicker, title];
        if (cover) {
            content.push(element("p", note.takeaway, "deck-lead"));
            if (note.caveat) content.push(element("p", note.caveat, "note"));
        } else {
            content.push(sectionView(section, false));
        }
        slide.classList.toggle("deck-cover", cover);
        slide.replaceChildren(...content);
        byId("prev").disabled = cover;
        byId("next").disabled = card === note.sections.length;
        byId("card-number").textContent = `${card + 1} / ${note.sections.length + 1}`;
        return title;
    }

    function changeCard(direction) {
        if (tab !== "results" || resultView !== "card" || !note) return;
        const next = card + direction;
        if (next < 0 || next > note.sections.length) return;
        card = next;
        window.scrollTo(0, 0);
        renderCard().focus({ preventScroll: true });
    }

    byId("prev").onclick = () => changeCard(-1);
    byId("next").onclick = () => changeCard(1);
    document.addEventListener("keydown", event => {
        if (tab !== "results" || resultView !== "card" || !note
            || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            changeCard(event.key === "ArrowLeft" ? -1 : 1);
        }
    });

    function exportNote(content, extension, type) {
        const file = new Blob([content], { type });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(file);
        link.download = noteFileName(note, extension);
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }

    byId("save").onclick = () => exportNote(noteHtml(note, video), "html", "text/html;charset=utf-8");
    byId("save-markdown").onclick = () => exportNote(noteMarkdown(note, video), "md", "text/markdown;charset=utf-8");

    byId("copy-note").onclick = async () => {
        const selection = note;
        if (!selection) return;
        const content = formatNote(selection, video, false).trimEnd();
        const feedback = byId("copy-status");
        const copyText = byId("copy-text");
        try {
            await navigator.clipboard.writeText(content);
            if (note !== selection) return;
            copyText.hidden = true;
            feedback.textContent = "분석 내용을 복사했습니다.";
        } catch {
            if (note !== selection) return;
            copyText.value = content;
            copyText.hidden = false;
            copyText.focus();
            copyText.select();
            feedback.textContent = "자동으로 복사하지 못했습니다. 선택된 텍스트를 복사해 주세요.";
        }
        feedback.hidden = false;
    };

    const generate = byId("generate-transcript");
    const transcriptStatus = byId("transcript-status");
    const transcriptBody = byId("transcript-body");
    const paste = byId("result-transcript-input");
    const durationInput = byId("transcript-duration");
    const query = byId("transcript-query");
    const matchStatus = byId("transcript-match");
    let matchIndex = -1;

    function resetSearch() {
        matchIndex = -1;
        transcriptBody.querySelector(".match")?.classList.remove("match");
        matchStatus.textContent = "";
    }

    function findTranscript() {
        const term = query.value.trim().toLocaleLowerCase();
        if (!term) return;
        const matches = Array.from(transcriptBody.children).filter(block =>
            Array.from(block.querySelectorAll("p")).some(line => line.textContent.toLocaleLowerCase().includes(term)));
        transcriptBody.querySelector(".match")?.classList.remove("match");
        if (!matches.length) {
            matchStatus.textContent = "검색 결과 없음";
            return;
        }
        matchIndex = (matchIndex + 1) % matches.length;
        matches[matchIndex].classList.add("match");
        matches[matchIndex].scrollIntoView({ block: "nearest" });
        matchStatus.textContent = `${matchIndex + 1} / ${matches.length}`;
    }

    query.oninput = resetSearch;
    query.onkeydown = event => { if (event.key === "Enter") findTranscript(); };
    byId("transcript-next").onclick = findTranscript;
    document.addEventListener("keydown", event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && tab === "transcript"
            && !byId("search-transcript").hidden) {
            event.preventDefault();
            query.focus();
            query.select();
        }
    });

    function selectVideo(source) {
        if (video === source) return;
        video = source;
        note = null;
        card = 0;
        transcript = { content: null, chunks: [], duration: null, estimated: false, checked: false };
        byId("caption-source").href = video;
        byId("transcript-options").hidden = false;
        byId("paste-details").open = false;
        paste.value = "";
        durationInput.value = "";
        generate.hidden = false;
        showTranscript("", "대본을 가져오거나 유튜브 스크립트를 붙여 넣으세요.");
        renderResults();
    }

    function showTranscript(text, origin, complete = false) {
        if (complete) transcript.content = { text, origin };
        const fragment = document.createDocumentFragment();
        for (const row of transcriptRows(text)) {
            const block = element("div", "", "transcript-block");
            if (row.time !== null) block.append(stamp(row.time));
            const speeches = row.text.split(/>{2,}/u).map(speech => speech.trim()).filter(Boolean);
            block.append(...speeches.map(speech => element("p", speech)));
            if (block.childElementCount) fragment.append(block);
        }
        transcriptBody.replaceChildren(fragment);
        transcriptStatus.textContent = origin;
        byId("save-transcript-offline").hidden = !complete;
        byId("search-transcript").hidden = !text;
        generate.hidden = complete;
        resetSearch();
    }

    function lock(value) {
        busy = value;
        for (const control of [run, address, generate, paste, durationInput, forgetKey, byId("use-transcript"),
            byId("summarize-transcript")]) control.disabled = value;
    }

    function currentKey() {
        const key = savedKey || keyInput.value.trim();
        if (!key) {
            navigate("settings");
            keyInput.focus();
            throw new Error("Gemini API 키를 입력한 뒤 다시 정리해 주세요.");
        }
        return key;
    }

    async function getTranscript(key) {
        if (transcript.content) return transcript.content.text;
        const override = durationInput.value.trim();
        if (override) {
            const seconds = parseDuration(override);
            if (!seconds || seconds > maxDuration) throw new Error("영상 길이를 MM:SS 또는 H:MM:SS로 입력하세요. 예: 1:14:42");
            if (seconds !== transcript.duration) transcript.chunks = [];
            transcript.duration = seconds;
            transcript.estimated = false;
        } else if (!transcript.checked && !transcript.duration) {
            transcript.checked = true;
            message("영상 길이를 확인하는 중…");
            transcript.duration = await estimateDuration(video, key);
            transcript.estimated = Boolean(transcript.duration);
        }
        const text = await transcribeVideo(video, key, message, fetch, sleep, {
            duration: transcript.duration,
            collected: transcript.chunks,
            onChunk: partial => showTranscript(partial, "전사 중 · 현재까지 받은 대본"),
        });
        const origin = transcript.estimated ? "Gemini 음성 전사 · 영상 길이는 추정값입니다." : "Gemini 음성 전사";
        showTranscript(text, origin, true);
        rememberSuccessfulKey(key);
        return text;
    }

    async function process({ summarize = true, fromPaste = false } = {}) {
        if (busy) return;
        if (activeBackground) {
            message("백그라운드에서 처리 중인 영상이 있습니다. 완료하거나 중지한 뒤 새 작업을 시작하세요.");
            return;
        }
        if (!navigator.onLine) {
            message("새 정리에는 인터넷이 필요합니다. 저장한 결과는 보관함에서 열 수 있습니다.", true);
            return;
        }
        try {
            selectVideo(normalizeYouTube(address.value));
            if (fromPaste) attachPasted();
            lock(true);
            const length = byId("length").value;
            const focus = byId("focus").value.trim();
            if (backgroundToggle.checked && "serviceWorker" in navigator) {
                await usePublicCaptions();
                if (!summarize && transcript.content) return;
                await queueBackground(currentKey(), length, focus, summarize);
                return;
            }
            let key;
            try {
                await usePublicCaptions();
                if (transcript.content && !summarize) {
                    message("");
                    return;
                }
                key = currentKey();
                await getTranscript(key);
            } catch (error) {
                if (!key || !summarize || [401, 403, 429].includes(error.geminiStatus)) throw error;
                if (transcript.chunks.length) {
                    transcriptStatus.textContent = error.message + " · 대본 가져오기를 누르면 다음 구간부터 다시 시도합니다.";
                } else {
                    transcriptStatus.textContent = error.message + " · 유튜브 스크립트를 붙여 넣을 수 있습니다.";
                    byId("paste-details").open = true;
                }
                message("대본을 완료하지 못해 영상으로 노트를 정리하는 중…");
            }
            if (!summarize) {
                message("");
                return;
            }
            const text = transcript.content?.text || "";
            if (text) message("대본에서 핵심 노트를 만드는 중…");
            const progress = update => message(update);
            try {
                note = await analyzeVideo(video, key, length, focus, fetch, progress,
                    sleep, text);
            } catch (error) {
                throw new Error("노트 정리 실패 · " + error.message, { cause: error });
            }
            rememberSuccessfulKey(key);
            card = 0;
            renderResults();
            if (tab === "home" || fromPaste) navigate("results");
            message(transcript.content ? "" : "노트가 준비됐습니다. 대본 탭에서 전사를 다시 시도할 수 있습니다.");
        } catch (error) {
            if (!summarize && keyInput !== document.activeElement) {
                transcriptStatus.textContent = error.message;
                if (!transcript?.content) byId("paste-details").open = true;
            }
            message(error.message, true);
        } finally {
            lock(false);
        }
    }

    function attachPasted() {
        const text = paste.value.trim();
        if (!text) {
            paste.focus();
            throw new Error("유튜브 스크립트를 먼저 붙여 넣으세요.");
        }
        showTranscript(text, "붙여 넣은 유튜브 스크립트", true);
        paste.value = "";
        byId("paste-details").open = false;
        message("");
    }

    async function usePublicCaptions() {
        const endpoint = document.querySelector('meta[name="caption-service"]')?.content;
        if (!endpoint || transcript.content || transcript.checked) return;
        message("공개 자막을 확인하는 중…");
        try {
            const url = new URL(endpoint);
            url.searchParams.set("v", new URL(video).searchParams.get("v"));
            const response = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(12000) });
            if (!response.ok) return;
            const data = await response.json();
            if (Number.isSafeInteger(data.duration) && data.duration > 0) transcript.duration = data.duration;
            if (typeof data.text === "string" && data.text.trim()) {
                showTranscript(data.text, data.automatic ? "YouTube 자동 자막" : "YouTube 공개 자막", true);
            }
        } catch {
            // Clip transcription and pasted captions remain available.
        }
    }

    form.addEventListener("submit", event => { event.preventDefault(); process(); });
    generate.onclick = () => process({ summarize: false });
    byId("summarize-transcript").onclick = () => process({ fromPaste: true });
    byId("use-transcript").onclick = () => {
        try { attachPasted(); } catch (error) { message(error.message, true); }
    };

    const libraryStatus = byId("library-status");
    const libraryList = byId("library-list");

    function openLibraryEntry(entry) {
        address.value = entry.video;
        selectVideo(entry.video);
        note = entry.note;
        card = 0;
        transcript = { content: null, chunks: [], duration: null, estimated: false, checked: false };
        showTranscript(entry.transcript?.text || "", entry.transcript?.origin || "저장된 대본이 없습니다.", Boolean(entry.transcript));
        renderResults();
        navigate(note ? "results" : "transcript");
        message(entry.backgroundError || "", Boolean(entry.backgroundError));
    }

    function saveLibraryEntry(entry) {
        return libraryStore("readwrite", store => {
            const existing = store.get(entry.video);
            existing.onsuccess = () => {
                store.put({
                    ...existing.result,
                    ...entry,
                    note: entry.note || existing.result?.note || null,
                    transcript: entry.transcript || existing.result?.transcript || null,
                });
            };
            return existing;
        });
    }

    async function refreshLibrary() {
        try {
            const entries = await libraryStore("readonly", store => store.getAll());
            entries.sort((a, b) => b.savedAt - a.savedAt);
            libraryList.replaceChildren(...entries.map(entry => {
                const row = element("li", "");
                const title = entry.note?.title || "대본 · " + new URL(entry.video).searchParams.get("v");
                const open = element("button", title, "secondary library-open");
                open.type = "button";
                open.onclick = () => {
                    if (busy) {
                        message("현재 작업을 마친 후 보관함의 결과를 열 수 있습니다.", true);
                        return;
                    }
                    openLibraryEntry(entry);
                };
                const remove = element("button", "삭제", "secondary");
                remove.type = "button";
                remove.setAttribute("aria-label", title + " 삭제");
                remove.onclick = async () => {
                    if (!window.confirm("이 기기에서 저장한 결과를 삭제할까요?")) return;
                    try {
                        await libraryStore("readwrite", store => store.delete(entry.video));
                        await refreshLibrary();
                    } catch {
                        message("보관함에서 삭제하지 못했습니다.", true);
                    }
                };
                row.append(open, remove);
                return row;
            }));
            libraryStatus.textContent = entries.length ? "" : "저장한 결과가 여기에 표시됩니다.";
            libraryStatus.hidden = Boolean(entries.length);
        } catch {
            libraryStatus.hidden = false;
            libraryStatus.textContent = "이 브라우저에서 보관함을 열 수 없습니다.";
        }
    }

    for (const id of ["save-offline", "deck-save-offline", "save-transcript-offline"]) {
        const button = byId(id);
        button.onclick = async () => {
            const entry = { video, note, transcript: transcript?.content, savedAt: Date.now() };
            if (!entry.video || (!entry.note && !entry.transcript)) return;
            button.disabled = true;
            try {
                await saveLibraryEntry(entry);
                if (!busy) message("보관함에 저장했습니다.");
                if (tab === "library") refreshLibrary();
            } catch {
                if (!busy) message("보관함에 저장하지 못했습니다.", true);
            } finally {
                button.disabled = false;
            }
        };
    }

    const backgroundToggle = byId("background-enabled");
    const backgroundNotice = byId("background-notice");
    const backgroundBox = byId("background-work");
    const backgroundProgress = byId("background-progress");
    const backgroundCancel = byId("background-cancel");
    const notifyButton = byId("enable-job-notification");
    const backgroundPref = "videodeepread:background";
    const cloudEndpoint = document.querySelector('meta[name="cloud-background-service"]')?.content;
    const cloudToggle = byId("cloud-background");
    const cloudPref = "videodeepread:cloud-background";
    const cloudRetry = byId("server-job-retry");
    let submittingCloud = false;
    let cloudCheckAfter = 0;
    let activeBackground;
    let checkingBackground = false;
    let wakeAfter = 0;
    let openBackground = new URL(location.href).searchParams.get("background");

    try {
        backgroundToggle.checked = localStorage.getItem(backgroundPref) === "1";
        cloudToggle.checked = Boolean(cloudEndpoint && localStorage.getItem(cloudPref) === "1");
    } catch { /* This setting is available for the current screen. */ }

    function saveBackgroundPrefs() {
        try {
            localStorage.setItem(backgroundPref, backgroundToggle.checked ? "1" : "0");
            localStorage.setItem(cloudPref, cloudToggle.checked ? "1" : "0");
        } catch { /* Session only. */ }
    }

    async function cloudCall(job, { method = "GET", payload, query = "" } = {}) {
        const headers = {};
        if (payload) headers["Content-Type"] = "application/json";
        if (job) headers.Authorization = "Bearer " + job.remote.secret;
        const response = await fetch(cloudEndpoint + query, {
            method, headers, credentials: "omit", redirect: "error", cache: "no-store",
            signal: AbortSignal.timeout(method === "POST" ? 40000 : 12000),
            ...(payload ? { body: JSON.stringify(payload) } : {}),
        });
        return { status: response.status, ok: response.ok, data: response.status === 204 ? null : await response.json() };
    }

    async function cloudSubscription(registration) {
        if (!("PushManager" in window) || globalThis.Notification?.permission !== "granted") return null;
        const current = await registration.pushManager.getSubscription();
        if (current) return current;
        const { data } = await cloudCall(null, { query: "?config=1" });
        if (!/^[A-Za-z0-9_-]{87}$/u.test(data?.publicKey || "")) return null;
        const binary = atob(data.publicKey.replaceAll("-", "+").replaceAll("_", "/") + "=");
        return registration.pushManager.subscribe({
            userVisibleOnly: true, applicationServerKey: Uint8Array.from(binary, char => char.charCodeAt(0)),
        });
    }

    async function submitCloudJob(job, key) {
        submittingCloud = true;
        cloudRetry.hidden = true;
        backgroundProgress.textContent = "서버에 분석을 접수 중…";
        try {
            let subscription = null;
            if (globalThis.Notification?.permission === "granted") {
                try {
                    const registration = await navigator.serviceWorker.getRegistration();
                    if (registration) subscription = (await cloudSubscription(registration))?.toJSON() || null;
                } catch { /* Server processing is available even without push permission. */ }
            }
            const { id, video: source, duration, summarize, length, focus, text, origin } = job;
            const response = await cloudCall(null, { method: "POST", payload: {
                id, secret: job.remote.secret, key, video: source, duration, summarize, length, focus, text, origin, subscription,
            } });
            if (!response.ok) {
                if (response.status < 500) {
                    await removeJob(job.id);
                    activeBackground = null;
                    backgroundBox.hidden = true;
                    message(response.data?.error || "서버에서 작업을 받지 못했습니다.", true);
                    return;
                }
                throw new Error("접수 확인 필요");
            }
            job.remote.accepted = true;
            await replaceJob(job);
            if (subscription) message("서버에서 계속 처리하고 완료되면 알립니다. 앱을 닫아도 됩니다.");
            else message("서버에서 계속 처리합니다. 알림을 받으려면 다음 작업 전에 설정에서 완료 알림을 허용하세요.");
        } catch {
            backgroundProgress.textContent = "서버 접수를 확인하지 못했습니다.";
            cloudRetry.hidden = false;
        } finally {
            submittingCloud = false;
        }
    }

    async function checkCloudJob(job) {
        if (!navigator.onLine) {
            backgroundProgress.textContent = "온라인이 되면 서버의 작업 상태를 확인합니다.";
            return job;
        }
        if (submittingCloud || Date.now() < cloudCheckAfter) return job;
        cloudCheckAfter = Date.now() + 6000;
        const response = await cloudCall(job);
        const state = response.data?.state;
        if (state === "running") {
            if (!job.remote.accepted) {
                job.remote.accepted = true;
                await replaceJob(job);
            }
            backgroundProgress.textContent = "서버에서 영상 처리 중…";
            cloudRetry.hidden = true;
            return job;
        }
        if (state === "not-accepted" || state === "missing" && !job.remote.accepted) {
            backgroundProgress.textContent = "서버에 아직 접수되지 않았습니다.";
            cloudRetry.hidden = false;
            return job;
        }
        if (state === "missing" || state === "failed") {
            return { ...job, stage: "error", text: "", error: state === "missing"
                ? "서버 결과를 열 수 없습니다. 영상을 다시 정리해 주세요." : "서버가 작업을 마치지 못했습니다." };
        }
        if (state !== "completed" || response.data.result?.video !== job.video) {
            backgroundProgress.textContent = "서버의 작업 상태를 다시 확인하는 중…";
            return job;
        }
        const result = response.data.result;
        return {
            ...job, stage: result.error ? "error" : "done",
            note: result.note ? validateNote(result.note) : null,
            text: typeof result.transcript?.text === "string" ? result.transcript.text : "",
            origin: result.transcript?.origin || "", warning: result.warning, error: result.error,
        };
    }

    function updateBackgroundSettings() {
        backgroundToggle.disabled = !("serviceWorker" in navigator) || !globalThis.indexedDB;
        byId("cloud-background-settings").hidden = !cloudEndpoint;
        cloudToggle.disabled = backgroundToggle.disabled;
        notifyButton.hidden = !("Notification" in window);
        notifyButton.disabled = !cloudToggle.checked && globalThis.Notification?.permission === "granted";
        notifyButton.textContent = notifyButton.disabled ? "완료 알림 허용됨" : cloudToggle.checked ? "서버 완료 알림 연결" : "완료 알림 허용";
    }

    backgroundToggle.onchange = () => {
        if (!backgroundToggle.checked) cloudToggle.checked = false;
        saveBackgroundPrefs();
        updateBackgroundSettings();
    };
    cloudToggle.onchange = () => {
        if (cloudToggle.checked) backgroundToggle.checked = true;
        saveBackgroundPrefs();
        updateBackgroundSettings();
    };
    notifyButton.onclick = async () => {
        try {
            const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
            if (permission === "granted" && cloudToggle.checked) {
                const registration = await backgroundRegistration(true);
                if (!registration || !await cloudSubscription(registration)) {
                    throw new Error("앱을 닫았다 다시 열거나 홈 화면에 설치한 뒤 알림을 연결해 주세요.");
                }
            }
            backgroundNotice.textContent = permission === "granted" ? "작업이 끝나면 이 기기에 알림을 표시합니다." :
                "알림을 쓰려면 앱 알림을 허용해 주세요. iPhone은 홈 화면에 설치한 앱에서 허용할 수 있습니다.";
        } catch {
            backgroundNotice.textContent = "알림을 연결하지 못했습니다. 홈 화면에 설치한 앱에서 알림 권한을 확인해 주세요.";
        }
        updateBackgroundSettings();
    };
    updateBackgroundSettings();

    function supportsJob(worker, remote = false) {
        return new Promise(resolve => {
            if (!worker) { resolve(false); return; }
            const channel = new MessageChannel();
            const finish = available => {
                clearTimeout(timeout);
                channel.port1.close();
                resolve(available);
            };
            const timeout = setTimeout(() => finish(false), 1600);
            channel.port1.onmessage = event => finish(event.data === true);
            try { worker.postMessage({ type: remote ? "remote-job-capability" : "job-capability" }, [channel.port2]); } catch { finish(false); }
        });
    }

    async function wakeBackground(job, registration = null) {
        const target = registration || await navigator.serviceWorker.getRegistration();
        if (!target?.active) return;
        const key = job.deviceKey ? undefined : (savedKey || keyInput.value.trim()) || undefined;
        if (!key && !job.deviceKey) return;
        target.active.postMessage({ type: "job-wake", id: job.id, key });
        if (job.deviceKey) await registerJobSync(target);
    }

    async function backgroundRegistration(remote = false) {
        const registration = await navigator.serviceWorker.getRegistration();
        if (!registration) return null;
        if (await supportsJob(registration.active, remote)) return registration;
        const waiting = registration.waiting;
        if (!waiting || !await supportsJob(waiting, remote)) return null;
        // The old worker does not handle jobs, so upgrading it cannot interrupt one.
        await new Promise(resolve => {
            const service = navigator.serviceWorker;
            const finish = () => {
                clearTimeout(timeout);
                service.removeEventListener("controllerchange", finish);
                resolve();
            };
            const timeout = setTimeout(finish, 2500);
            service.addEventListener("controllerchange", finish, { once: true });
            waiting.postMessage({ type: "job-enable-update" });
        });
        return await supportsJob(registration.active, remote) ? registration : null;
    }

    async function queueBackground(key, length, focus, summarize) {
        const remote = Boolean(cloudEndpoint && cloudToggle.checked);
        const registration = await backgroundRegistration(remote);
        if (!registration?.active) {
            throw new Error("백그라운드 기능을 준비 중입니다. 앱을 닫았다가 다시 열고 정리해 주세요.");
        }
        const override = durationInput.value.trim();
        const duration = override ? parseDuration(override) : transcript.duration;
        if ((override && !duration) || duration > maxDuration) {
            throw new Error("3시간 이하의 영상 길이를 MM:SS 또는 H:MM:SS로 입력하세요.");
        }
        const job = {
            id: crypto.randomUUID(), video, stage: "prepare", summarize, length, focus,
            text: transcript.content?.text || "", origin: transcript.content?.origin || "",
            duration, estimated: !override && transcript.estimated,
            chunks: transcript.duration === duration ? transcript.chunks : [],
            ...(remote ? { remote: { secret: Array.from(crypto.getRandomValues(new Uint8Array(32)),
                byte => byte.toString(16).padStart(2, "0")).join(""), accepted: false } } :
                savedKey || rememberKey.checked ? { deviceKey: key } : {}),
            notify: globalThis.Notification?.permission === "granted",
        };
        if (!await enqueueJob(job)) throw new Error("보관함에 옮길 작업이 있거나 다른 영상이 처리 중입니다.");
        activeBackground = job;
        message("");
        if (remote) await submitCloudJob(job, key);
        else await wakeBackground(job, registration);
        await refreshBackground();
    }

    function clearOpenBackground() {
        if (!openBackground) return;
        openBackground = null;
        const url = new URL(location.href);
        if (url.searchParams.has("background")) {
            url.searchParams.delete("background");
            history.replaceState(history.state, "", url);
        }
    }

    async function refreshBackground() {
        if (checkingBackground) return;
        checkingBackground = true;
        try {
            let job = await readJob();
            activeBackground = job;
            backgroundBox.hidden = !job;
            if (!job?.remote) cloudRetry.hidden = true;
            if (job?.remote && cloudEndpoint) job = await checkCloudJob(job);
            if (job && (job.stage === "done" || job.stage === "error")) {
                const text = job.text || job.chunks.filter(Boolean).join("\n");
                const origin = job.origin || (job.warning ? "Gemini 음성 전사 · 일부 구간" :
                    job.estimated ? "Gemini 음성 전사 · 영상 길이는 추정값입니다." : "Gemini 음성 전사");
                const entry = {
                    video: job.video, note: job.note, transcript: text ? { text, origin } : null,
                    savedAt: Date.now(), backgroundId: job.id, backgroundError: job.error || "",
                };
                if (entry.note || entry.transcript) await saveLibraryEntry(entry);
                // Keep the completed record until the device has stored the result.
                if (job.remote) void cloudCall(job, { method: "DELETE" }).catch(() => {});
                await removeJob(job.id);
                activeBackground = null;
                backgroundBox.hidden = true;
                const key = keyInput.value.trim();
                if (job.stage === "done" && key && job.video === video) rememberSuccessfulKey(key);
                if ((entry.note || entry.transcript) && (openBackground === job.id || tab === "home" && video === job.video)) {
                    openLibraryEntry(entry);
                }
                if (job.error) message(job.error, true);
                else if (job.warning) message("정리 결과와 전사한 구간을 보관함에 저장했습니다.");
                else message("작업이 끝났습니다. 결과를 보관함에 저장했습니다.");
                if (tab === "library") await refreshLibrary();
                if (openBackground === job.id) clearOpenBackground();
                return;
            }
            if (openBackground && (!job || job.id !== openBackground)) {
                const entries = await libraryStore("readonly", store => store.getAll());
                const entry = entries.find(value => value.backgroundId === openBackground);
                if (entry && !busy) openLibraryEntry(entry);
                if (!busy) clearOpenBackground();
            }
            if (!job || job.remote) return;
            if (!job.deviceKey && !savedKey && !keyInput.value.trim()) {
                backgroundProgress.textContent = "설정에서 Gemini 키를 입력하면 백그라운드 작업을 이어갑니다.";
            } else if (!navigator.onLine) {
                backgroundProgress.textContent = "인터넷에 연결되면 백그라운드 작업을 이어갑니다.";
            } else if (job.stage === "transcribe" && job.duration) {
                const total = Math.ceil(job.duration / clipSeconds);
                backgroundProgress.textContent = `백그라운드 전사 중 · ${job.chunks.length}/${total} 구간 완료`;
            } else {
                backgroundProgress.textContent = job.stage === "summary" ? "백그라운드에서 노트를 정리 중…" : "백그라운드에서 대본을 준비 중…";
            }
            if (document.visibilityState === "visible" && navigator.onLine && Date.now() >= wakeAfter) {
                wakeAfter = Date.now() + 8000;
                await wakeBackground(job);
            }
        } catch {
            if (activeBackground) message("백그라운드 작업 상태를 확인하지 못했습니다. 앱을 다시 열어 주세요.", true);
        } finally {
            checkingBackground = false;
        }
    }

    cloudRetry.onclick = async () => {
        if (!activeBackground?.remote || submittingCloud) return;
        try { await submitCloudJob(activeBackground, currentKey()); }
        catch (error) { message(error.message, true); }
        await refreshBackground();
    };

    backgroundCancel.onclick = async () => {
        if (submittingCloud || !activeBackground || !window.confirm("진행 중인 백그라운드 작업을 중지할까요?")) return;
        const job = activeBackground;
        const id = job.id;
        try {
            if (job.remote && !(await cloudCall(job, { method: "DELETE", query: "?cancel=1" })).ok) {
                throw new Error("서버 취소 실패");
            }
            await removeJob(id);
            const registration = await navigator.serviceWorker.getRegistration();
            registration?.active?.postMessage({ type: "job-canceled", id });
            await refreshBackground();
            message("백그라운드 작업을 중지했습니다.");
        } catch {
            message("작업을 중지하지 못했습니다.", true);
        }
    };

    if ("serviceWorker" in navigator) {
        navigator.serviceWorker.addEventListener("message", event => {
            if (event.data?.type === "job-open") openBackground = event.data.id;
            cloudCheckAfter = 0;
            if (event.data?.type === "job-update" || event.data?.type === "job-open") void refreshBackground();
        });
        navigator.serviceWorker.addEventListener("controllerchange", () => { void refreshBackground(); });
        const returnToApp = () => {
            if (document.visibilityState === "visible") {
                wakeAfter = 0;
                cloudCheckAfter = 0;
                void refreshBackground();
            }
        };
        document.addEventListener("visibilitychange", returnToApp);
        window.addEventListener("pageshow", returnToApp);
        window.addEventListener("online", returnToApp);
        keyInput.onchange = returnToApp;
        setInterval(() => {
            if ((activeBackground || openBackground) && document.visibilityState === "visible") void refreshBackground();
        }, 4000);
        void refreshBackground();
    }

    const launch = new URL(location.href).searchParams;
    if (/^[\w-]{11}$/u.test(launch.get("v") || "")) {
        address.value = normalizeYouTube("youtu.be/" + launch.get("v"));
        selectVideo(address.value);
        if (parseDuration(launch.get("duration") || "")) durationInput.value = launch.get("duration");
    }
}

if (typeof document !== "undefined") {
    setupInstall();
    startPage();
}
