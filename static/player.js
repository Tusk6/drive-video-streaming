(function () {
    "use strict";

    const RN = window.RN;
    const el = RN.el;
    const clear = RN.clear;

    const SUB_SIZE_KEY = "rn_subtitle_size";
    const SUB_PREFS_KEY = "rn_subtitle_prefs_v1";
    const ctx = JSON.parse(document.getElementById("watch-context").textContent || "{}");
    const video = ctx.video || {};
    const title = ctx.title || {};
    const prevEpisode = ctx.prev_episode || null;
    const nextEpisode = ctx.next_episode || null;
    const VIDEO_KEY = video.key;
    const isSeries = title.kind === "series";
    const episodes = isSeries ? (title.episodes || []) : [];
    const watchHue = RN.hues(title.title || video.title || VIDEO_KEY);
    document.body.style.setProperty("--h1", watchHue.h1);
    document.body.style.setProperty("--h2", watchHue.h2);

    const stageEl = document.getElementById("stage");
    const player = document.getElementById("player");
    const subOverlay = document.getElementById("sub-overlay");
    const stageHud = document.getElementById("stage-hud");
    const skipIntroBtn = document.getElementById("skip-intro-btn");
    const upnextCard = document.getElementById("upnext-card");
    const upnextThumb = document.getElementById("upnext-thumb");
    const upnextCount = document.getElementById("upnext-count");
    const upnextTitle = document.getElementById("upnext-title");
    const upnextGo = document.getElementById("upnext-go");
    const upnextStay = document.getElementById("upnext-stay");
    const upnextBarFill = document.getElementById("upnext-bar-fill");

    const watchBack = document.getElementById("watch-back");
    const watchBackLabel = document.getElementById("watch-back-label");
    const theaterBtn = document.getElementById("theater-btn");
    const watchLayout = document.getElementById("watch-layout");
    const watchSide = document.getElementById("watch-side");
    const sideSeriesTitle = document.getElementById("side-series-title");
    const sideSummary = document.getElementById("side-summary");
    const sideSeason = document.getElementById("side-season");
    const sideFilter = document.getElementById("side-filter");
    const sideList = document.getElementById("side-list");

    const deckSeries = document.getElementById("deck-series");
    const deckTitle = document.getElementById("deck-title");
    const deckMeta = document.getElementById("deck-meta");
    const progressStatus = document.getElementById("progress-status");
    const prevEpBtn = document.getElementById("prev-ep-btn");
    const nextEpBtn = document.getElementById("next-ep-btn");

    const speedSelect = document.getElementById("speed-select");
    const sleepSelect = document.getElementById("sleep-select");
    const sleepPill = document.getElementById("sleep-pill");
    const sleepPillText = document.getElementById("sleep-pill-text");
    const localSubInput = document.getElementById("local-sub-input");
    const localSubBtn = document.getElementById("local-sub-btn");
    const subManageLabel = document.getElementById("sub-manage-label");
    const subTuneBtn = document.getElementById("sub-tune-btn");
    const subPanel = document.getElementById("sub-panel");
    const subStyleReset = document.getElementById("sub-style-reset");
    const subPreviewStage = document.getElementById("sub-preview-stage");
    const subPreviewOverlay = document.getElementById("sub-preview-overlay");
    const subPreviewLine = document.getElementById("sub-preview-line");
    const subSizeRange = document.getElementById("sub-size-range");
    const subSizeVal = document.getElementById("sub-size-val");
    const subPosRange = document.getElementById("sub-pos-range");
    const subPosVal = document.getElementById("sub-pos-val");
    const subFontSelect = document.getElementById("sub-font-select");
    const subOpacityRange = document.getElementById("sub-opacity-range");
    const subOpacityVal = document.getElementById("sub-opacity-val");
    const subEarlierBtn = document.getElementById("sub-earlier-btn");
    const subEarlierFine = document.getElementById("sub-earlier-fine");
    const subLaterBtn = document.getElementById("sub-later-btn");
    const subLaterFine = document.getElementById("sub-later-fine");
    const subOffsetReset = document.getElementById("sub-offset-reset");
    const subOffsetLabel = document.getElementById("sub-offset-label");
    const markIntroBtn = document.getElementById("mark-intro-btn");
    const markIntroLabel = document.getElementById("mark-intro-label");
    const restartBtn = document.getElementById("restart-btn");
    const shareTimeBtn = document.getElementById("share-time-btn");
    const pipBtn = document.getElementById("pip-btn");
    const saveBtn = document.getElementById("save-btn");
    const saveIcon = document.getElementById("save-icon");
    const saveLabel = document.getElementById("save-label");
    const externalBtn = document.getElementById("external-btn");
    const externalPanel = document.getElementById("external-panel");
    const externalNote = document.getElementById("external-note");
    const streamUrlInput = document.getElementById("stream-url-input");
    const copyStreamBtn = document.getElementById("copy-stream-btn");
    const openVlcBtn = document.getElementById("open-vlc-btn");
    const downloadBtn = document.getElementById("download-btn");

    let hudTimer = null;
    let upnextTimer = null;
    let sleepTimer = null;
    let sleepEndTime = 0;
    let sleepOnEnd = false;
    let lastSavedMs = 0;
    let localSubBlobUrl = null;
    let subtitleOffset = 0;
    let currentSubtitles = Array.isArray(video.subtitles) ? video.subtitles.slice() : [];
    let activeSubKey = currentSubtitles.length > 0 ? currentSubtitles[0].key : "";
    let lastShownSubKey = activeSubKey;
    let oauthConfigured = false;
    let progressMap = {};
    let autoSkippedIntro = false;
    let activeSeason = video.season || "";

    function flashHud(msg) {
        stageHud.textContent = msg;
        stageHud.classList.add("is-visible");
        if (hudTimer) clearTimeout(hudTimer);
        hudTimer = setTimeout(function () {
            stageHud.classList.remove("is-visible");
        }, 820);
    }

    function convertSrtToWebVtt(rawText) {
        const clean = String(rawText || "")
            .replace(/^\uFEFF/, "")
            .replace(/\r\n/g, "\n")
            .replace(/\r/g, "\n")
            .trim();
        if (clean.startsWith("WEBVTT")) return clean + "\n";
        const converted = clean.replace(
            /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})/g,
            function (_m, sh, sm, ss, sms, eh, em, es, ems) {
                return (
                    String(sh).padStart(2, "0") + ":" + sm + ":" + ss + "." + sms +
                    " --> " +
                    String(eh).padStart(2, "0") + ":" + em + ":" + es + "." + ems
                );
            }
        );
        return "WEBVTT\n\n" + converted + "\n";
    }

    /* Header & Metadata ---------------------------------------------------- */
    watchBack.href = "/title/" + title.key;
    watchBackLabel.textContent = title.title || "Quay lại thư viện";

    if (isSeries) {
        const curIdx = episodes.findIndex(function (e) { return e.key === VIDEO_KEY; });
        const epTag = RN.episodeLabel(video, curIdx >= 0 ? curIdx : 0);
        const epSub = RN.episodeName(video);
        deckSeries.hidden = false;
        deckSeries.textContent = title.title;
        deckSeries.href = "/title/" + title.key;
        deckTitle.textContent = epTag + (epSub ? ": " + epSub : "");
    } else {
        deckTitle.textContent = title.title || video.title || video.name;
    }

    clear(deckMeta);
    if (video.season) deckMeta.appendChild(el("span", { text: video.season }));
    if (title.year) deckMeta.appendChild(el("span", { text: String(title.year) }));
    if (video.resolution) deckMeta.appendChild(el("span", { class: "res-tag", text: video.resolution }));
    if (video.ext) deckMeta.appendChild(el("span", { text: video.ext }));
    if (video.size) deckMeta.appendChild(el("span", { text: RN.formatBytes(video.size) }));

    /* Theater Mode --------------------------------------------------------- */
    function applyTheater(on) {
        document.body.classList.toggle("theater-mode", on);
        theaterBtn.classList.toggle("is-on", on);
        RN.store.set(RN.KEYS.theater, on ? "1" : "0");
    }
    applyTheater(RN.store.get(RN.KEYS.theater, "0") === "1");
    theaterBtn.addEventListener("click", function () {
        const next = !document.body.classList.contains("theater-mode");
        applyTheater(next);
        flashHud(next ? "Chế độ rạp: Bật" : "Chế độ rạp: Tắt");
    });

    /* Watchlist Save ------------------------------------------------------- */
    function syncSaveUi() {
        const saved = RN.isSaved(title.key);
        saveBtn.classList.toggle("is-on", saved);
        RN.setIcon(saveIcon, saved ? "check" : "bookmark");
        saveLabel.textContent = saved ? "Đã lưu" : "Lưu";
    }
    syncSaveUi();
    saveBtn.addEventListener("click", function () {
        const nowSaved = RN.toggleSaved(title.key);
        syncSaveUi();
        RN.toast(nowSaved ? "Đã lưu: " + title.title : "Đã bỏ lưu: " + title.title);
    });

    /* Video Source & Subtitles --------------------------------------------- */
    player.src = "/video/" + VIDEO_KEY;
    if (title.backdrop || video.thumb_large) {
        player.poster = video.thumb_large || title.backdrop;
    }

    const DEFAULT_SUB_PREFS = {
        size: 100,
        position: 10,
        color: "#ffffff",
        bg: "none",
        shadow: "soft",
        font: "sans",
        weight: "600",
        opacity: 100,
    };

    const SUB_FONT_MAP = {
        sans: '"Be Vietnam Pro", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
        serif: 'Georgia, "Times New Roman", "Noto Serif", serif',
        mono: '"JetBrains Mono", "Cascadia Mono", Consolas, monospace',
    };

    const SUB_SHADOW_MAP = {
        soft: "0 1px 2px rgba(0, 0, 0, 0.95), 0 2px 8px rgba(0, 0, 0, 0.75), 0 0 14px rgba(0, 0, 0, 0.45)",
        outline: "-1.5px -1.5px 0 #000, 1.5px -1.5px 0 #000, -1.5px 1.5px 0 #000, 1.5px 1.5px 0 #000, 0 2px 6px rgba(0, 0, 0, 0.85)",
        strong: "0 2px 4px rgba(0, 0, 0, 1), 0 4px 12px rgba(0, 0, 0, 0.95), 0 0 22px rgba(0, 0, 0, 0.85)",
        none: "none",
    };

    const SUB_NATIVE_BG_MAP = {
        none: "transparent",
        soft: "rgba(6, 10, 16, 0.42)",
        dark: "rgba(6, 10, 16, 0.78)",
        glass: "rgba(10, 16, 26, 0.62)",
    };

    const ALLOWED_SUB_COLORS = ["#ffffff", "#ffd859", "#9be7ff", "#a7f3d0", "#fbcfe8"];

    function clampNum(val, min, max, fallback) {
        const n = Number(val);
        if (!Number.isFinite(n)) return fallback;
        return Math.max(min, Math.min(max, Math.round(n)));
    }

    function hexToRgba(hex, alpha) {
        const clean = String(hex || "#ffffff").replace("#", "");
        if (clean.length !== 6) return "rgba(255, 255, 255, " + alpha + ")";
        const r = parseInt(clean.slice(0, 2), 16);
        const g = parseInt(clean.slice(2, 4), 16);
        const b = parseInt(clean.slice(4, 6), 16);
        if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
            return "rgba(255, 255, 255, " + alpha + ")";
        }
        return "rgba(" + r + ", " + g + ", " + b + ", " + alpha + ")";
    }

    function loadSubPrefs() {
        const stored = RN.store.json(SUB_PREFS_KEY, null);
        if (stored && typeof stored === "object") {
            return {
                size: clampNum(stored.size, 60, 200, DEFAULT_SUB_PREFS.size),
                position: clampNum(stored.position, 4, 88, DEFAULT_SUB_PREFS.position),
                color: ALLOWED_SUB_COLORS.indexOf(String(stored.color || "").toLowerCase()) >= 0
                    ? String(stored.color).toLowerCase()
                    : DEFAULT_SUB_PREFS.color,
                bg: Object.prototype.hasOwnProperty.call(SUB_NATIVE_BG_MAP, stored.bg)
                    ? stored.bg
                    : DEFAULT_SUB_PREFS.bg,
                shadow: Object.prototype.hasOwnProperty.call(SUB_SHADOW_MAP, stored.shadow)
                    ? stored.shadow
                    : DEFAULT_SUB_PREFS.shadow,
                font: Object.prototype.hasOwnProperty.call(SUB_FONT_MAP, stored.font)
                    ? stored.font
                    : DEFAULT_SUB_PREFS.font,
                weight: ["400", "600", "700"].indexOf(String(stored.weight)) >= 0
                    ? String(stored.weight)
                    : DEFAULT_SUB_PREFS.weight,
                opacity: clampNum(stored.opacity, 50, 100, DEFAULT_SUB_PREFS.opacity),
            };
        }
        const legacySize = RN.store.get(SUB_SIZE_KEY, "");
        const migrated = Object.assign({}, DEFAULT_SUB_PREFS);
        if (legacySize === "small") migrated.size = 80;
        else if (legacySize === "large") migrated.size = 130;
        else if (legacySize === "medium") migrated.size = 100;
        return migrated;
    }

    function saveSubPrefs(prefs) {
        RN.store.setJson(SUB_PREFS_KEY, prefs);
    }

    let subPrefs = loadSubPrefs();
    const boundTracks = new WeakSet();
    const subStyleEl = document.createElement("style");
    document.head.appendChild(subStyleEl);

    function appendSafeCueNodes(targetEl, sourceNode) {
        if (!sourceNode) return;
        const nodes = sourceNode.childNodes ? Array.from(sourceNode.childNodes) : [sourceNode];
        nodes.forEach(function (node) {
            if (node.nodeType === Node.TEXT_NODE) {
                const parts = String(node.nodeValue || "").split(/\r?\n/);
                parts.forEach(function (part, idx) {
                    if (idx > 0) targetEl.appendChild(document.createElement("br"));
                    if (part) targetEl.appendChild(document.createTextNode(part));
                });
            } else if (node.nodeType === Node.ELEMENT_NODE) {
                const tag = node.tagName.toUpperCase();
                if (tag === "BR") {
                    targetEl.appendChild(document.createElement("br"));
                } else if (tag === "I" || tag === "B" || tag === "U") {
                    const cleanEl = document.createElement(tag.toLowerCase());
                    appendSafeCueNodes(cleanEl, node);
                    targetEl.appendChild(cleanEl);
                } else {
                    appendSafeCueNodes(targetEl, node);
                }
            }
        });
    }

    function isNativeSubtitleMode() {
        return (document.fullscreenElement === player) || (document.pictureInPictureElement === player);
    }

    function applyCuePositions() {
        const linePct = Math.max(5, Math.min(94, 100 - subPrefs.position));
        Array.from(player.textTracks).forEach(function (track) {
            if (!track.cues) return;
            Array.from(track.cues).forEach(function (cue) {
                try {
                    if ("snapToLines" in cue) cue.snapToLines = false;
                    if ("line" in cue) cue.line = linePct;
                } catch (_err) {}
            });
        });
    }

    function renderActiveSubtitles() {
        if (!subOverlay) return;
        clear(subOverlay);
        if (subOverlay.hidden || isNativeSubtitleMode()) return;

        const tracks = Array.from(player.textTracks);
        const cues = [];
        tracks.forEach(function (track) {
            if (track.mode !== "showing" || !track.activeCues) return;
            Array.from(track.activeCues).forEach(function (cue) {
                cues.push(cue);
            });
        });

        cues.forEach(function (cue) {
            const lineEl = document.createElement("div");
            lineEl.className = "sub-cue-line";
            if (typeof cue.getCueAsHTML === "function") {
                appendSafeCueNodes(lineEl, cue.getCueAsHTML());
            } else {
                appendSafeCueNodes(lineEl, document.createTextNode(cue.text || ""));
            }
            if (lineEl.childNodes.length > 0) {
                subOverlay.appendChild(lineEl);
            }
        });
    }

    function syncSubtitleRenderMode() {
        const useNative = isNativeSubtitleMode();
        player.classList.toggle("use-custom-sub", !useNative);
        if (subOverlay) subOverlay.hidden = useNative;
        if (useNative) applyCuePositions();
        renderActiveSubtitles();
    }

    function attachTrackListeners(track) {
        if (!track || boundTracks.has(track)) return;
        boundTracks.add(track);
        track.addEventListener("cuechange", renderActiveSubtitles);
    }

    if (player.textTracks) {
        Array.from(player.textTracks).forEach(attachTrackListeners);
        player.textTracks.addEventListener("addtrack", function (e) {
            if (e && e.track) attachTrackListeners(e.track);
        });
        player.textTracks.addEventListener("change", function () {
            const trackEls = player.querySelectorAll("track");
            let foundKey = "";
            Array.from(player.textTracks).forEach(function (t, idx) {
                if (t.mode === "showing") {
                    const elNode = trackEls[idx];
                    foundKey = elNode ? (elNode.dataset.subKey || "__native__") : "__native__";
                }
            });
            activeSubKey = foundKey;
            if (foundKey) lastShownSubKey = foundKey;
            renderActiveSubtitles();
        });
    }

    function updateStageWidthVar() {
        if (!stageEl) return;
        const w = Math.max(320, stageEl.clientWidth || 960);
        stageEl.style.setProperty("--stage-w", w + "px");
    }
    updateStageWidthVar();
    if (typeof ResizeObserver === "function" && stageEl) {
        const stageRo = new ResizeObserver(updateStageWidthVar);
        stageRo.observe(stageEl);
    } else {
        window.addEventListener("resize", updateStageWidthVar, { passive: true });
    }

    document.addEventListener("fullscreenchange", function () {
        updateStageWidthVar();
        syncSubtitleRenderMode();
    });
    player.addEventListener("enterpictureinpicture", syncSubtitleRenderMode);
    player.addEventListener("leavepictureinpicture", syncSubtitleRenderMode);

    function applySubPrefs(nextPrefs) {
        subPrefs = Object.assign({}, DEFAULT_SUB_PREFS, nextPrefs || subPrefs);
        saveSubPrefs(subPrefs);

        const scaleStr = (subPrefs.size / 100).toFixed(2);
        const fontVal = SUB_FONT_MAP[subPrefs.font] || SUB_FONT_MAP.sans;
        const shadowVal = SUB_SHADOW_MAP[subPrefs.shadow] || SUB_SHADOW_MAP.soft;
        const opacityVal = (subPrefs.opacity / 100).toFixed(2);
        const nativeBg = SUB_NATIVE_BG_MAP[subPrefs.bg] || "transparent";
        const nativeColor = hexToRgba(subPrefs.color, Number(opacityVal));

        if (subOverlay) {
            subOverlay.style.setProperty("--sub-scale", scaleStr);
            subOverlay.style.setProperty("--sub-color", subPrefs.color);
            subOverlay.style.setProperty("--sub-font", fontVal);
            subOverlay.style.setProperty("--sub-weight", subPrefs.weight);
            subOverlay.style.setProperty("--sub-opacity", opacityVal);
            subOverlay.style.setProperty("--sub-shadow", shadowVal);
            subOverlay.dataset.bg = subPrefs.bg;
            if (subPrefs.position >= 75) {
                subOverlay.style.top = (100 - subPrefs.position) + "%";
                subOverlay.style.bottom = "auto";
            } else {
                subOverlay.style.bottom = subPrefs.position + "%";
                subOverlay.style.top = "auto";
            }
        }

        if (subPreviewOverlay && subPreviewLine) {
            subPreviewOverlay.dataset.bg = subPrefs.bg;
            subPreviewOverlay.style.setProperty("--sub-scale", scaleStr);
            subPreviewOverlay.style.setProperty("--sub-color", subPrefs.color);
            subPreviewOverlay.style.setProperty("--sub-font", fontVal);
            subPreviewOverlay.style.setProperty("--sub-weight", subPrefs.weight);
            subPreviewOverlay.style.setProperty("--sub-opacity", opacityVal);
            subPreviewOverlay.style.setProperty("--sub-shadow", shadowVal);
            if (subPrefs.position >= 75) {
                subPreviewOverlay.style.top = "12px";
                subPreviewOverlay.style.bottom = "auto";
            } else if (subPrefs.position >= 20) {
                subPreviewOverlay.style.top = "50%";
                subPreviewOverlay.style.bottom = "auto";
                subPreviewOverlay.style.transform = "translateY(-50%)";
            } else {
                const mappedBottom = Math.max(8, Math.min(26, subPrefs.position));
                subPreviewOverlay.style.bottom = mappedBottom + "px";
                subPreviewOverlay.style.top = "auto";
            }
            if (subPrefs.position < 20 || subPrefs.position >= 75) {
                subPreviewOverlay.style.transform = "";
            }
        }

        const nativeFontPx = Math.round(22 * (subPrefs.size / 100));
        const nativeFsPx = Math.round(34 * (subPrefs.size / 100));
        subStyleEl.textContent =
            "#player:not(.use-custom-sub)::cue {" +
            " font-family: " + fontVal + ";" +
            " font-weight: " + subPrefs.weight + ";" +
            " font-size: " + nativeFontPx + "px;" +
            " color: " + nativeColor + ";" +
            " background-color: " + nativeBg + ";" +
            " text-shadow: " + shadowVal + ";" +
            "}" +
            "#player:not(.use-custom-sub):fullscreen::cue {" +
            " font-size: " + nativeFsPx + "px;" +
            "}";

        if (isNativeSubtitleMode()) applyCuePositions();

        if (subSizeRange) subSizeRange.value = String(subPrefs.size);
        if (subSizeVal) subSizeVal.textContent = subPrefs.size + "%";
        document.querySelectorAll(".sub-size-btn").forEach(function (btn) {
            btn.classList.toggle("is-on", Number(btn.dataset.subSize) === subPrefs.size);
        });

        if (subPosRange) subPosRange.value = String(subPrefs.position);
        if (subPosVal) {
            subPosVal.textContent = subPrefs.position >= 75
                ? "Trên (" + subPrefs.position + "%)"
                : subPrefs.position + "%";
        }
        document.querySelectorAll(".sub-pos-btn").forEach(function (btn) {
            btn.classList.toggle("is-on", Number(btn.dataset.subPos) === subPrefs.position);
        });

        document.querySelectorAll(".sub-color-swatch").forEach(function (btn) {
            const match = String(btn.dataset.subColor || "").toLowerCase() === subPrefs.color;
            btn.classList.toggle("is-on", match);
            btn.setAttribute("aria-pressed", match ? "true" : "false");
        });

        document.querySelectorAll(".sub-bg-btn").forEach(function (btn) {
            btn.classList.toggle("is-on", btn.dataset.subBg === subPrefs.bg);
        });

        document.querySelectorAll(".sub-shadow-btn").forEach(function (btn) {
            btn.classList.toggle("is-on", btn.dataset.subShadow === subPrefs.shadow);
        });

        if (subFontSelect) subFontSelect.value = subPrefs.font;
        document.querySelectorAll(".sub-weight-btn").forEach(function (btn) {
            btn.classList.toggle("is-on", btn.dataset.subWeight === subPrefs.weight);
        });

        if (subOpacityRange) subOpacityRange.value = String(subPrefs.opacity);
        if (subOpacityVal) subOpacityVal.textContent = subPrefs.opacity + "%";
    }

    function updateSubManageButton() {
        const count = currentSubtitles.length;
        const hasLocal = Boolean(document.getElementById("local-user-track"));
        if (subManageLabel) {
            subManageLabel.textContent = count > 0 ? "Phụ đề (" + count + ")" : "Phụ đề";
        }
        localSubBtn.classList.toggle("is-on", count > 0 || hasLocal);
    }

    function activateTrackByKey(targetKey) {
        activeSubKey = targetKey || "";
        if (targetKey) lastShownSubKey = targetKey;
        const trackEls = player.querySelectorAll("track");
        Array.from(player.textTracks).forEach(function (t, idx) {
            attachTrackListeners(t);
            const trackEl = trackEls[idx];
            const elKey = trackEl ? (trackEl.dataset.subKey || "") : "";
            if (targetKey) {
                t.mode = elKey === targetKey ? "showing" : "disabled";
            } else {
                t.mode = "disabled";
            }
        });
        if (isNativeSubtitleMode()) applyCuePositions();
        renderActiveSubtitles();
    }

    function syncPlayerSubtitles(list, activateKey) {
        currentSubtitles = Array.isArray(list) ? list.slice() : [];
        const oldManaged = player.querySelectorAll("track[data-managed='1']");
        oldManaged.forEach(function (node) { node.remove(); });

        const targetKey = activateKey !== undefined
            ? activateKey
            : (currentSubtitles.some(function (s) { return s.key === activeSubKey; })
                ? activeSubKey
                : (currentSubtitles[0] ? currentSubtitles[0].key : ""));
        activeSubKey = targetKey;
        if (targetKey) lastShownSubKey = targetKey;

        currentSubtitles.forEach(function (sub, idx) {
            const track = el("track", {
                kind: "subtitles",
                label: sub.label || ("Phụ đề " + (idx + 1)),
                srclang: sub.lang || "vi",
                src: "/api/subtitle/" + encodeURIComponent(sub.key) + ".vtt",
                default: Boolean(targetKey && sub.key === targetKey),
                dataset: { managed: "1", subKey: sub.key },
            });
            track.addEventListener("load", function () {
                if (activeSubKey === sub.key) {
                    activateTrackByKey(sub.key);
                }
                if (isNativeSubtitleMode()) applyCuePositions();
            }, { once: true });
            player.appendChild(track);
            if (track.track) attachTrackListeners(track.track);
        });

        setTimeout(function () {
            if (targetKey && !document.getElementById("local-user-track")) {
                activateTrackByKey(targetKey);
            }
            subtitleOffset = 0;
            subOffsetLabel.textContent = "0.0s";
            renderActiveSubtitles();
        }, 80);
        updateSubManageButton();
    }

    syncSubtitleRenderMode();
    applySubPrefs(subPrefs);
    syncPlayerSubtitles(currentSubtitles, activeSubKey);

    /* Subtitle Customization Controls & Time Sync ------------------------- */
    document.querySelectorAll(".sub-size-btn").forEach(function (btn) {
        btn.addEventListener("click", function () {
            applySubPrefs(Object.assign({}, subPrefs, { size: clampNum(btn.dataset.subSize, 60, 200, 100) }));
        });
    });
    if (subSizeRange) {
        subSizeRange.addEventListener("input", function () {
            applySubPrefs(Object.assign({}, subPrefs, { size: clampNum(subSizeRange.value, 60, 200, 100) }));
        });
    }

    document.querySelectorAll(".sub-pos-btn").forEach(function (btn) {
        btn.addEventListener("click", function () {
            applySubPrefs(Object.assign({}, subPrefs, { position: clampNum(btn.dataset.subPos, 4, 88, 10) }));
        });
    });
    if (subPosRange) {
        subPosRange.addEventListener("input", function () {
            applySubPrefs(Object.assign({}, subPrefs, { position: clampNum(subPosRange.value, 4, 88, 10) }));
        });
    }

    document.querySelectorAll(".sub-color-swatch").forEach(function (btn) {
        btn.addEventListener("click", function () {
            applySubPrefs(Object.assign({}, subPrefs, { color: btn.dataset.subColor || "#ffffff" }));
        });
    });

    document.querySelectorAll(".sub-bg-btn").forEach(function (btn) {
        btn.addEventListener("click", function () {
            applySubPrefs(Object.assign({}, subPrefs, { bg: btn.dataset.subBg || "none" }));
        });
    });

    document.querySelectorAll(".sub-shadow-btn").forEach(function (btn) {
        btn.addEventListener("click", function () {
            applySubPrefs(Object.assign({}, subPrefs, { shadow: btn.dataset.subShadow || "soft" }));
        });
    });

    if (subFontSelect) {
        subFontSelect.addEventListener("change", function () {
            applySubPrefs(Object.assign({}, subPrefs, { font: subFontSelect.value || "sans" }));
        });
    }

    document.querySelectorAll(".sub-weight-btn").forEach(function (btn) {
        btn.addEventListener("click", function () {
            applySubPrefs(Object.assign({}, subPrefs, { weight: btn.dataset.subWeight || "600" }));
        });
    });

    if (subOpacityRange) {
        subOpacityRange.addEventListener("input", function () {
            applySubPrefs(Object.assign({}, subPrefs, { opacity: clampNum(subOpacityRange.value, 50, 100, 100) }));
        });
    }

    if (subStyleReset) {
        subStyleReset.addEventListener("click", function () {
            applySubPrefs(DEFAULT_SUB_PREFS);
            RN.toast("Đã khôi phục kiểu phụ đề mặc định");
        });
    }

    function shiftSubtitles(deltaSec) {
        const nextOffset = Math.round((subtitleOffset + deltaSec) * 10) / 10;
        const appliedDelta = nextOffset - subtitleOffset;
        subtitleOffset = nextOffset;
        subOffsetLabel.textContent = (subtitleOffset > 0 ? "+" : "") + subtitleOffset.toFixed(1) + "s";

        Array.from(player.textTracks).forEach(function (track) {
            if (!track.cues) return;
            Array.from(track.cues).forEach(function (cue) {
                cue.startTime = Math.max(0, cue.startTime + appliedDelta);
                cue.endTime = Math.max(cue.startTime + 0.2, cue.endTime + appliedDelta);
            });
        });
        renderActiveSubtitles();
    }

    subTuneBtn.addEventListener("click", function () {
        subPanel.hidden = !subPanel.hidden;
        subTuneBtn.classList.toggle("is-on", !subPanel.hidden);
    });
    subEarlierBtn.addEventListener("click", function () { shiftSubtitles(-0.5); });
    if (subEarlierFine) subEarlierFine.addEventListener("click", function () { shiftSubtitles(-0.1); });
    if (subLaterFine) subLaterFine.addEventListener("click", function () { shiftSubtitles(0.1); });
    subLaterBtn.addEventListener("click", function () { shiftSubtitles(0.5); });
    subOffsetReset.addEventListener("click", function () {
        if (subtitleOffset !== 0) shiftSubtitles(-subtitleOffset);
    });

    async function loadLocalSubtitleFile(file) {
        if (!file) return false;
        try {
            const buffer = await file.arrayBuffer();
            const bytes = new Uint8Array(buffer);
            let text;
            if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
                text = new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(buffer);
            } else {
                text = new TextDecoder("utf-8").decode(buffer);
            }
            const vtt = convertSrtToWebVtt(text);
            if (localSubBlobUrl) URL.revokeObjectURL(localSubBlobUrl);
            localSubBlobUrl = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));

            Array.from(player.textTracks).forEach(function (t) { t.mode = "disabled"; });
            const old = document.getElementById("local-user-track");
            if (old) old.remove();

            const track = el("track", {
                id: "local-user-track",
                kind: "subtitles",
                label: "Phụ đề tạm: " + file.name,
                srclang: "vi",
                src: localSubBlobUrl,
                default: true,
                dataset: { subKey: "__local__" },
            });
            player.appendChild(track);
            setTimeout(function () {
                activateTrackByKey("__local__");
                subtitleOffset = 0;
                subOffsetLabel.textContent = "0.0s";
            }, 80);

            updateSubManageButton();
            RN.toast("Đã nạp phụ đề tạm: " + file.name);
            return true;
        } catch (_err) {
            RN.toast("Không đọc được tệp phụ đề");
            return false;
        }
    }

    function readFileAsBase64(file) {
        return new Promise(function (resolve, reject) {
            const reader = new FileReader();
            reader.onload = function () {
                const raw = String(reader.result || "");
                const idx = raw.indexOf(",");
                resolve(idx >= 0 ? raw.slice(idx + 1) : raw);
            };
            reader.onerror = function () {
                reject(new Error("Không đọc được tệp phụ đề"));
            };
            reader.readAsDataURL(file);
        });
    }

    function openSubtitleManager() {
        const listBox = el("div", { class: "sub-list" });
        const oauthNote = el("div", { class: "sub-status-note", text: "Đang kiểm tra trạng thái Google Drive..." });

        const fileInput = el("input", {
            class: "sub-file-input",
            type: "file",
            accept: ".srt,.vtt",
        });
        const fileMeta = el("div", { class: "sub-file-meta", text: "Chưa chọn tệp (tối đa 5 MB, hỗ trợ .srt / .vtt)" });
        fileInput.addEventListener("change", function () {
            const f = fileInput.files && fileInput.files[0];
            if (!f) {
                fileMeta.textContent = "Chưa chọn tệp (tối đa 5 MB, hỗ trợ .srt / .vtt)";
                return;
            }
            fileMeta.textContent = f.name + " (" + RN.formatBytes(f.size) + ")";
        });

        const langSelect = el("select", { class: "field", "aria-label": "Ngôn ngữ phụ đề" }, [
            el("option", { value: "vi", text: "Tiếng Việt (vi)" }),
            el("option", { value: "en", text: "English (en)" }),
            el("option", { value: "ja", text: "日本語 (ja)" }),
            el("option", { value: "ko", text: "한국어 (ko)" }),
            el("option", { value: "zh", text: "中文 (zh)" }),
            el("option", { value: "fr", text: "Français (fr)" }),
            el("option", { value: "es", text: "Español (es)" }),
            el("option", { value: "und", text: "Khác" }),
        ]);

        const labelInput = el("input", {
            class: "field",
            type: "text",
            maxlength: "80",
            placeholder: "Nhãn hiển thị (tùy chọn, vd: Vietsub bản đẹp)",
            "aria-label": "Nhãn hiển thị phụ đề",
        });

        const modeShare = el("input", { type: "radio", name: "rn_sub_mode", value: "share_all", checked: true });
        const modeLocal = el("input", { type: "radio", name: "rn_sub_mode", value: "local_only" });
        const defaultCheck = el("input", { type: "checkbox", checked: true });
        const defaultRow = el("label", { class: "sub-check-row" }, [
            defaultCheck,
            el("span", { text: "Đặt làm phụ đề mặc định cho tất cả người xem" }),
        ]);

        function syncModeUi() {
            const isLocal = modeLocal.checked;
            defaultRow.hidden = isLocal;
            langSelect.disabled = isLocal;
            labelInput.disabled = isLocal;
            submitBtn.textContent = isLocal ? "Nạp tạm trên máy này" : "Tải lên cho tất cả người xem";
        }
        modeShare.addEventListener("change", syncModeUi);
        modeLocal.addEventListener("change", syncModeUi);

        const uploadMsg = el("div", { class: "sub-upload-msg", hidden: true });
        const submitBtn = el("button", { class: "btn btn-primary btn-sm", type: "button", text: "Tải lên cho tất cả người xem" });

        function renderOauthNote() {
            clear(oauthNote);
            if (oauthConfigured) {
                oauthNote.classList.add("is-connected");
                oauthNote.textContent = "Đã kết nối OAuth 2.0: phụ đề mới sẽ lưu thẳng vào thư mục Google Drive của video.";
            } else {
                oauthNote.classList.remove("is-connected");
                oauthNote.textContent = "Chưa gắn OAuth 2.0: hệ thống sẽ thử Google Drive trước, nếu bị chặn quota My Drive sẽ tự động lưu dự phòng trên máy chủ cho mọi người xem.";
            }
        }

        function renderSubList() {
            clear(listBox);
            if (!currentSubtitles.length) {
                listBox.appendChild(el("div", {
                    class: "sub-empty",
                    text: "Chưa có phụ đề nào cho video này. Tải tệp .srt hoặc .vtt bên dưới để mọi người xem đều có thể bật ngay.",
                }));
                return;
            }
            currentSubtitles.forEach(function (sub, idx) {
                const isDrive = sub.source === "drive";
                const isActive = !document.getElementById("local-user-track") && activeSubKey === sub.key;
                const badges = [
                    el("span", {
                        class: "sub-badge " + (isDrive ? "sub-badge-drive" : "sub-badge-server"),
                        text: isDrive ? "Google Drive" : "Máy chủ",
                    }),
                    el("span", {
                        class: "sub-badge sub-badge-lang",
                        text: String(sub.lang || "und").toUpperCase(),
                    }),
                ];
                if (sub.is_default || idx === 0) {
                    badges.push(el("span", { class: "sub-badge sub-badge-default", text: "Mặc định" }));
                }

                const useBtn = el("button", {
                    class: "btn btn-sm " + (isActive ? "btn-primary" : "btn-ghost"),
                    type: "button",
                    text: isActive ? "Đang bật" : "Chọn",
                });
                useBtn.addEventListener("click", function () {
                    const localOld = document.getElementById("local-user-track");
                    if (localOld) localOld.remove();
                    activateTrackByKey(sub.key);
                    updateSubManageButton();
                    renderSubList();
                    RN.toast("Đã bật phụ đề: " + (sub.label || sub.name));
                });

                const delBtn = el("button", {
                    class: "icon-btn sub-del-btn",
                    type: "button",
                    title: "Xóa phụ đề",
                    "aria-label": "Xóa phụ đề",
                }, RN.icon("trash"));
                delBtn.addEventListener("click", async function () {
                    if (!window.confirm("Xóa phụ đề \"" + (sub.label || sub.name) + "\"?")) return;
                    delBtn.disabled = true;
                    try {
                        const res = await fetch(
                            "/api/video/" + encodeURIComponent(VIDEO_KEY) + "/subtitles/" + encodeURIComponent(sub.key),
                            { method: "DELETE", headers: RN.adminHeaders() }
                        );
                        const data = await res.json();
                        if (!res.ok) throw new Error((data && data.detail) || "Không xóa được phụ đề");
                        syncPlayerSubtitles(data.subtitles || []);
                        renderSubList();
                        RN.toast(data.removed_from === "drive" ? "Đã chuyển phụ đề vào Thùng rác Drive" : "Đã xóa phụ đề khỏi máy chủ");
                    } catch (err) {
                        RN.toast(err.message || "Lỗi khi xóa phụ đề");
                        delBtn.disabled = false;
                    }
                });

                listBox.appendChild(el("div", { class: "sub-item" }, [
                    el("div", { class: "sub-item-info" }, [
                        el("div", { class: "sub-item-title", text: sub.label || sub.name || ("Phụ đề " + (idx + 1)) }),
                        el("div", { class: "sub-item-badges" }, badges),
                    ]),
                    el("div", { class: "sub-item-actions" }, [useBtn, delBtn]),
                ]));
            });
        }

        const dialogOverlay = RN.dialog("Quản lý phụ đề", [
            el("section", { class: "dialog-section" }, [
                el("h3", { text: "Phụ đề hiện có (tự động nạp cho tất cả người xem)" }),
                listBox,
            ]),
            el("section", { class: "dialog-section" }, [
                el("h3", { text: "Tải lên phụ đề mới (.srt / .vtt)" }),
                oauthNote,
                el("div", { class: "sub-upload-form" }, [
                    el("div", { class: "sub-file-row" }, [fileInput, fileMeta]),
                    el("div", { class: "sub-mode-group" }, [
                        el("label", { class: "sub-mode-option" }, [
                            modeShare,
                            el("span", { text: "Lưu cho tất cả người xem (Drive / dự phòng máy chủ)" }),
                        ]),
                        el("label", { class: "sub-mode-option" }, [
                            modeLocal,
                            el("span", { text: "Chỉ xem tạm trên máy này" }),
                        ]),
                    ]),
                    el("div", { class: "field-row" }, [langSelect, labelInput]),
                    defaultRow,
                    uploadMsg,
                    el("div", { class: "field-row" }, [submitBtn]),
                ]),
            ]),
        ], "dialog-wide");

        renderSubList();
        renderOauthNote();
        syncModeUi();

        fetch("/api/video/" + encodeURIComponent(VIDEO_KEY) + "/subtitles")
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
                if (!data) return;
                oauthConfigured = Boolean(data.oauth_configured);
                renderOauthNote();
                if (Array.isArray(data.subtitles)) {
                    syncPlayerSubtitles(data.subtitles);
                    renderSubList();
                }
            })
            .catch(function () {});

        submitBtn.addEventListener("click", async function () {
            const file = fileInput.files && fileInput.files[0];
            if (!file) {
                RN.toast("Vui lòng chọn tệp phụ đề .srt hoặc .vtt");
                return;
            }
            if (!/\.(srt|vtt)$/i.test(file.name)) {
                RN.toast("Chỉ hỗ trợ tệp định dạng .srt hoặc .vtt");
                return;
            }
            if (file.size > 5 * 1024 * 1024) {
                RN.toast("Tệp phụ đề vượt quá giới hạn 5 MB");
                return;
            }

            if (modeLocal.checked) {
                const ok = await loadLocalSubtitleFile(file);
                if (ok) {
                    const closeBtn = dialogOverlay.querySelector(".dialog-head .icon-btn");
                    if (closeBtn) closeBtn.click();
                    else {
                        dialogOverlay.remove();
                        document.documentElement.classList.remove("has-overlay");
                    }
                }
                return;
            }

            uploadMsg.hidden = true;
            submitBtn.disabled = true;
            const prevText = submitBtn.textContent;
            submitBtn.textContent = "Đang tải lên...";

            try {
                const b64 = await readFileAsBase64(file);
                const res = await fetch("/api/video/" + encodeURIComponent(VIDEO_KEY) + "/subtitles", {
                    method: "POST",
                    headers: RN.adminHeaders({ "Content-Type": "application/json" }),
                    body: JSON.stringify({
                        filename: file.name,
                        content_base64: b64,
                        lang: langSelect.value,
                        label: labelInput.value.trim(),
                        set_default: Boolean(defaultCheck.checked),
                        target: "auto",
                    }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error((data && data.detail) || "Tải lên phụ đề thất bại");

                const localOld = document.getElementById("local-user-track");
                if (localOld) localOld.remove();

                const newKey = data.subtitle && data.subtitle.key ? data.subtitle.key : undefined;
                syncPlayerSubtitles(data.subtitles || [], newKey);
                renderSubList();

                fileInput.value = "";
                fileMeta.textContent = "Chưa chọn tệp (tối đa 5 MB, hỗ trợ .srt / .vtt)";
                labelInput.value = "";

                uploadMsg.hidden = false;
                if (data.stored_in === "drive") {
                    uploadMsg.className = "sub-upload-msg is-ok";
                    uploadMsg.textContent = "Đã lưu trực tiếp lên Google Drive và bật cho tất cả người xem.";
                    RN.toast("Đã lưu phụ đề lên Google Drive!");
                } else {
                    uploadMsg.className = "sub-upload-msg is-warn";
                    uploadMsg.textContent = data.fallback_reason
                        ? "Đã lưu dự phòng trên máy chủ cho mọi người xem. Lý do: " + data.fallback_reason
                        : "Đã lưu trên máy chủ và bật cho tất cả người xem.";
                    RN.toast("Đã lưu phụ đề trên máy chủ (tất cả người xem đều thấy)");
                }
            } catch (err) {
                uploadMsg.hidden = false;
                uploadMsg.className = "sub-upload-msg is-err";
                uploadMsg.textContent = err.message || "Không tải lên được phụ đề";
                RN.toast(err.message || "Lỗi khi tải lên phụ đề");
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = prevText;
            }
        });
    }

    localSubBtn.addEventListener("click", openSubtitleManager);
    localSubInput.addEventListener("change", async function () {
        const file = localSubInput.files && localSubInput.files[0];
        if (!file) return;
        await loadLocalSubtitleFile(file);
        localSubInput.value = "";
    });

    /* Playback Speed & Volume Memory --------------------------------------- */
    const savedSpeed = parseFloat(RN.store.get(RN.KEYS.speed, "1"));
    if (Number.isFinite(savedSpeed) && savedSpeed >= 0.5 && savedSpeed <= 3) {
        speedSelect.value = String(savedSpeed);
        player.playbackRate = savedSpeed;
    }
    const savedVol = parseFloat(RN.store.get(RN.KEYS.volume, "1"));
    if (Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= 1) {
        player.volume = savedVol;
    }

    player.addEventListener("loadedmetadata", function () {
        const spd = parseFloat(speedSelect.value || "1");
        if (Number.isFinite(spd)) player.playbackRate = spd;
    });
    player.addEventListener("volumechange", function () {
        RN.store.set(RN.KEYS.volume, String(player.volume));
    });
    speedSelect.addEventListener("change", function () {
        const spd = parseFloat(speedSelect.value || "1");
        if (Number.isFinite(spd)) {
            player.playbackRate = spd;
            RN.store.set(RN.KEYS.speed, String(spd));
            flashHud("Tốc độ " + spd + "x");
        }
    });

    /* Sleep Timer ---------------------------------------------------------- */
    function clearSleepTimer() {
        if (sleepTimer) {
            clearInterval(sleepTimer);
            sleepTimer = null;
        }
        sleepEndTime = 0;
        sleepOnEnd = false;
        sleepPill.hidden = true;
    }

    sleepSelect.addEventListener("change", function () {
        const val = sleepSelect.value;
        clearSleepTimer();
        if (val === "0") {
            RN.toast("Đã tắt hẹn giờ");
            return;
        }
        if (val === "end") {
            sleepOnEnd = true;
            sleepPill.hidden = false;
            sleepPillText.textContent = "Tắt sau tập này";
            RN.toast("Sẽ dừng phát sau khi hết tập này");
            return;
        }
        const mins = parseInt(val, 10);
        if (!Number.isFinite(mins) || mins <= 0) return;
        sleepEndTime = Date.now() + mins * 60000;
        sleepPill.hidden = false;
        const tick = function () {
            const left = Math.max(0, Math.round((sleepEndTime - Date.now()) / 1000));
            if (left <= 0) {
                player.pause();
                clearSleepTimer();
                sleepSelect.value = "0";
                RN.toast("Đã tạm dừng theo hẹn giờ ngủ");
                return;
            }
            sleepPillText.textContent = "Ngủ sau " + RN.formatClock(left);
        };
        tick();
        sleepTimer = setInterval(tick, 1000);
        RN.toast("Hẹn giờ dừng phát sau " + mins + " phút");
    });

    /* Skip Intro (Metadata or Custom Local Mark) --------------------------- */
    function getIntroWindow() {
        const local = RN.store.json(RN.KEYS.introPrefix + title.key, null);
        if (local && Number.isFinite(local.start) && Number.isFinite(local.end) && local.end > local.start) {
            return local;
        }
        if (Number.isFinite(title.intro_start) && Number.isFinite(title.intro_end) && title.intro_end > title.intro_start) {
            return { start: title.intro_start, end: title.intro_end };
        }
        return null;
    }

    let pendingIntroStart = null;
    function syncIntroBtnLabel() {
        const win = getIntroWindow();
        if (pendingIntroStart !== null) {
            markIntroBtn.classList.add("is-on");
            markIntroLabel.textContent = "Kết thúc Intro (" + RN.formatClock(pendingIntroStart) + ")";
        } else if (win) {
            markIntroBtn.classList.add("is-on");
            markIntroLabel.textContent = "Intro " + RN.formatClock(win.start) + "–" + RN.formatClock(win.end);
        } else {
            markIntroBtn.classList.remove("is-on");
            markIntroLabel.textContent = "Đặt mốc Intro";
        }
    }
    syncIntroBtnLabel();

    markIntroBtn.addEventListener("click", function () {
        const cur = Math.floor(player.currentTime || 0);
        if (pendingIntroStart === null) {
            pendingIntroStart = cur;
            syncIntroBtnLabel();
            RN.toast("Đã chọn đầu Intro tại " + RN.formatClock(cur) + ". Tua tới cuối Intro và bấm lại để lưu.");
            return;
        }
        if (cur <= pendingIntroStart + 2) {
            RN.store.remove(RN.KEYS.introPrefix + title.key);
            pendingIntroStart = null;
            syncIntroBtnLabel();
            RN.toast("Đã xóa mốc Intro tùy chỉnh");
            return;
        }
        RN.store.setJson(RN.KEYS.introPrefix + title.key, { start: pendingIntroStart, end: cur });
        RN.toast("Đã lưu mốc Intro: " + RN.formatClock(pendingIntroStart) + " – " + RN.formatClock(cur));
        pendingIntroStart = null;
        syncIntroBtnLabel();
    });

    function checkSkipIntro() {
        const win = getIntroWindow();
        if (!win) {
            skipIntroBtn.hidden = true;
            return;
        }
        const cur = player.currentTime || 0;
        const inWindow = cur >= win.start && cur < win.end - 1;
        skipIntroBtn.hidden = !inWindow;

        const autoSkip = RN.store.get(RN.KEYS.autoskip, "0") === "1";
        if (inWindow && autoSkip && !autoSkippedIntro) {
            autoSkippedIntro = true;
            player.currentTime = win.end;
            skipIntroBtn.hidden = true;
            flashHud("Đã bỏ qua phần giới thiệu");
        }
    }

    skipIntroBtn.addEventListener("click", function () {
        const win = getIntroWindow();
        if (!win) return;
        player.currentTime = win.end;
        skipIntroBtn.hidden = true;
        flashHud("Đã bỏ qua giới thiệu");
    });

    /* PiP, Share Timestamp & External Stream / VLC ------------------------- */
    if (document.pictureInPictureEnabled) {
        pipBtn.hidden = false;
        pipBtn.addEventListener("click", async function () {
            try {
                if (document.pictureInPictureElement) await document.exitPictureInPicture();
                else await player.requestPictureInPicture();
            } catch (_err) {
                RN.toast("Không thể bật Hình trong hình lúc này");
            }
        });
    }

    shareTimeBtn.addEventListener("click", async function () {
        const sec = Math.max(0, Math.floor(player.currentTime || 0));
        const link = window.location.origin + "/watch/" + VIDEO_KEY + (sec > 0 ? "?t=" + sec : "");
        if (await RN.copyText(link)) {
            RN.toast("Đã sao chép link tại " + RN.formatClock(sec));
        }
    });

    const streamUrl = window.location.origin + "/video/" + VIDEO_KEY;
    streamUrlInput.value = streamUrl;
    openVlcBtn.href = "vlc://" + streamUrl;
    downloadBtn.href = "/video/" + VIDEO_KEY + "?download=1";

    externalBtn.addEventListener("click", function () {
        externalPanel.hidden = !externalPanel.hidden;
        externalBtn.classList.toggle("is-on", !externalPanel.hidden);
    });
    copyStreamBtn.addEventListener("click", async function () {
        if (await RN.copyText(streamUrl)) RN.toast("Đã sao chép liên kết stream");
    });
    player.addEventListener("error", function () {
        externalPanel.hidden = false;
        externalPanel.classList.add("is-warning");
        externalNote.textContent =
            "Trình duyệt không giải mã được định dạng/âm thanh của tệp này (thường gặp ở MKV, HEVC, AC3 hoặc DTS). Hãy mở bằng VLC hoặc tải tệp gốc bên dưới.";
    });

    /* Episode Nav & Auto-Next ---------------------------------------------- */
    if (prevEpisode) {
        prevEpBtn.hidden = false;
        prevEpBtn.href = "/watch/" + prevEpisode.key;
    }
    if (nextEpisode) {
        nextEpBtn.hidden = false;
        nextEpBtn.href = "/watch/" + nextEpisode.key;
    }

    function cancelUpNext() {
        if (upnextTimer) {
            clearInterval(upnextTimer);
            upnextTimer = null;
        }
        upnextCard.hidden = true;
        upnextBarFill.style.width = "0%";
    }
    upnextStay.addEventListener("click", cancelUpNext);

    function startUpNext() {
        const autoNext = RN.store.get(RN.KEYS.autonext, "1") !== "0";
        if (!nextEpisode || !autoNext || sleepOnEnd) return;
        cancelUpNext();
        const nextIdx = episodes.findIndex(function (e) { return e.key === nextEpisode.key; });
        const label = RN.episodeLabel(nextEpisode, nextIdx >= 0 ? nextIdx : 0);
        const sub = RN.episodeName(nextEpisode);

        clear(upnextThumb);
        upnextThumb.appendChild(RN.art(nextEpisode.thumb || title.backdrop || title.poster, label, { landscape: true }));
        upnextTitle.textContent = label + (sub ? ": " + sub : "");
        upnextTitle.href = "/watch/" + nextEpisode.key;
        upnextGo.href = "/watch/" + nextEpisode.key;

        let remaining = 8;
        upnextCount.textContent = "Tập tiếp theo sau " + remaining + "s";
        upnextCard.hidden = false;
        requestAnimationFrame(function () {
            upnextBarFill.style.width = "100%";
        });

        upnextTimer = setInterval(function () {
            remaining -= 1;
            if (remaining <= 0) {
                cancelUpNext();
                window.location.href = "/watch/" + nextEpisode.key;
            } else {
                upnextCount.textContent = "Tập tiếp theo sau " + remaining + "s";
            }
        }, 1000);
    }

    /* Progress Resume & Sync ----------------------------------------------- */
    async function loadProgress() {
        const urlT = parseFloat(new URLSearchParams(window.location.search).get("t") || "");
        const local = RN.readLocalProgress(VIDEO_KEY) || { position: 0, duration: 0, updated_at: 0, completed: false };
        let chosen = local;

        try {
            const res = await fetch("/api/progress/" + encodeURIComponent(VIDEO_KEY) + "?viewer_id=" + encodeURIComponent(RN.viewerId()));
            if (res.ok) {
                const srv = await res.json();
                if (Number(srv.updated_at || 0) >= Number(local.updated_at || 0) && Number(srv.updated_at || 0) > 0) {
                    chosen = {
                        position: Number(srv.position || 0),
                        duration: Number(srv.duration || 0),
                        updated_at: Number(srv.updated_at || 0),
                        completed: Boolean(srv.completed),
                    };
                    RN.writeLocalProgress(VIDEO_KEY, chosen);
                }
            }
        } catch (_err) {}

        function applyStart() {
            if (Number.isFinite(urlT) && urlT > 0) {
                const target = Number.isFinite(player.duration) ? Math.min(urlT, Math.max(0, player.duration - 2)) : urlT;
                player.currentTime = target;
                progressStatus.textContent = "Mở tại mốc " + RN.formatClock(target);
                return;
            }
            const pos = Number(chosen.position || 0);
            if (!chosen.completed && pos > 5 && (!Number.isFinite(player.duration) || pos < player.duration - 5)) {
                player.currentTime = pos;
                progressStatus.textContent = "Tiếp tục từ " + RN.formatClock(pos);
            } else if (chosen.completed) {
                progressStatus.textContent = "Đã xem trước đó — phát từ đầu";
            } else {
                progressStatus.textContent = "Sẵn sàng phát";
            }
        }

        if (player.readyState >= 1) applyStart();
        else player.addEventListener("loadedmetadata", applyStart, { once: true });
    }

    async function saveProgress(force, explicitPos, markCompleted) {
        if (!Number.isFinite(player.currentTime) && explicitPos === undefined) return;
        const pos = explicitPos !== undefined ? explicitPos : player.currentTime;
        const dur = Number.isFinite(player.duration) ? player.duration : 0;
        const isDone = Boolean(markCompleted || (dur > 0 && pos >= Math.max(dur - 2, 0)));
        const effectivePos = isDone ? 0 : pos;

        const saved = RN.writeLocalProgress(VIDEO_KEY, {
            position: effectivePos,
            duration: dur,
            completed: isDone,
            updated_at: Math.floor(Date.now() / 1000),
        });
        progressMap[VIDEO_KEY] = saved;

        const nowMs = Date.now();
        if (!force && nowMs - lastSavedMs < 2000) return;
        lastSavedMs = nowMs;

        try {
            const res = await fetch("/api/progress/" + encodeURIComponent(VIDEO_KEY), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    viewer_id: RN.viewerId(),
                    position: effectivePos,
                    duration: dur,
                    completed: isDone,
                }),
                keepalive: true,
            });
            if (res.ok) {
                progressStatus.textContent = isDone
                    ? "Đã đánh dấu hoàn thành"
                    : "Đã lưu tại " + RN.formatClock(effectivePos);
            }
        } catch (_err) {}
    }

    restartBtn.addEventListener("click", function () {
        cancelUpNext();
        player.currentTime = 0;
        saveProgress(true, 0, false);
        progressStatus.textContent = "Phát lại từ 00:00";
        player.play().catch(function () {});
        flashHud("Phát lại từ đầu");
    });

    player.addEventListener("timeupdate", function () {
        checkSkipIntro();
        renderActiveSubtitles();
        saveProgress(false);
    });
    player.addEventListener("seeked", function () {
        cancelUpNext();
        checkSkipIntro();
        renderActiveSubtitles();
        saveProgress(true);
    });
    player.addEventListener("emptied", renderActiveSubtitles);
    player.addEventListener("pause", function () {
        if (!player.ended) saveProgress(true);
    });
    player.addEventListener("ended", function () {
        saveProgress(true, 0, true);
        renderSidebar();
        if (sleepOnEnd) {
            clearSleepTimer();
            sleepSelect.value = "0";
            RN.toast("Đã hết tập — dừng phát theo hẹn giờ ngủ");
            return;
        }
        startUpNext();
    });

    window.addEventListener("beforeunload", function () {
        if (!Number.isFinite(player.currentTime)) return;
        const pos = player.ended ? 0 : (player.currentTime || 0);
        const dur = Number.isFinite(player.duration) ? player.duration : 0;
        const done = Boolean(player.ended || (dur > 0 && pos >= Math.max(dur - 2, 0)));
        const effectivePos = done ? 0 : pos;
        RN.writeLocalProgress(VIDEO_KEY, { position: effectivePos, duration: dur, completed: done });
        if (navigator.sendBeacon) {
            navigator.sendBeacon(
                "/api/progress/" + encodeURIComponent(VIDEO_KEY),
                new Blob([JSON.stringify({
                    viewer_id: RN.viewerId(),
                    position: effectivePos,
                    duration: dur,
                    completed: done,
                })], { type: "application/json" })
            );
        }
    });

    /* Episode Sidebar ------------------------------------------------------ */
    function renderSidebar() {
        if (!isSeries || !episodes.length) {
            watchSide.hidden = true;
            watchLayout.classList.add("no-side");
            return;
        }
        watchSide.hidden = false;
        watchLayout.classList.remove("no-side");
        sideSeriesTitle.textContent = title.title;
        sideSummary.textContent = episodes.length + " tập";

        const seasons = title.seasons || [];
        clear(sideSeason);
        if (seasons.length > 1) {
            sideSeason.hidden = false;
            sideSeason.appendChild(el("option", { value: "", text: "Mọi phần" }));
            seasons.forEach(function (s) {
                sideSeason.appendChild(el("option", { value: s, text: s, selected: activeSeason === s }));
            });
        } else {
            sideSeason.hidden = true;
        }

        const q = RN.normalize(sideFilter.value.trim());
        clear(sideList);

        episodes.forEach(function (ep, idx) {
            if (activeSeason && ep.season !== activeSeason) return;
            const epLabel = RN.episodeLabel(ep, idx);
            const epSub = RN.episodeName(ep);
            if (q && RN.normalize([epLabel, epSub, ep.name, ep.season].join(" ")).indexOf(q) === -1) {
                return;
            }
            const isCurrent = ep.key === VIDEO_KEY;
            const st = RN.progressState(progressMap, ep.key);
            const pct = st.status === "done" ? 100 : st.percent;

            const thumb = el("div", { class: "side-thumb" }, [
                RN.art(ep.thumb || title.backdrop || title.poster, epLabel, { landscape: true }),
                isCurrent ? el("div", { class: "side-now" }, RN.icon("play")) : null,
                pct > 0 ? el("div", { class: "bar" + (st.status === "done" ? " is-done" : "") }, el("i", { style: "width:" + pct + "%" })) : null,
            ]);

            const metaItems = [];
            if (isCurrent) metaItems.push(el("span", { style: "color:var(--accent-2)", text: "Đang phát" }));
            else if (st.status === "done") metaItems.push(el("span", { class: "is-done", text: "Đã xem" }));
            else if (st.status === "watching") metaItems.push(el("span", { text: RN.formatClock(st.position) }));
            else if (ep.duration) metaItems.push(el("span", { text: RN.formatDuration(ep.duration) }));

            sideList.appendChild(el("li", null, el("a", {
                class: "side-item" + (isCurrent ? " is-current" : ""),
                href: "/watch/" + ep.key,
            }, [
                thumb,
                el("div", null, [
                    el("div", { class: "side-label", text: epLabel + (ep.season ? " / " + ep.season : "") }),
                    el("div", { class: "side-name", text: epSub || ep.title || ep.name }),
                    metaItems.length ? el("div", { class: "side-meta" }, metaItems) : null,
                ]),
            ])));
        });
    }

    sideSeason.addEventListener("change", function () {
        activeSeason = sideSeason.value;
        renderSidebar();
    });
    sideFilter.addEventListener("input", RN.debounce(renderSidebar, 100));

    /* Keyboard Shortcuts --------------------------------------------------- */
    document.addEventListener("keydown", function (e) {
        const tag = (e.target && e.target.tagName) || "";
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || RN.hasOpenOverlay()) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        const onVideo = e.target === player;
        const key = e.key.toLowerCase();

        if (key === "k" || (e.key === " " && !onVideo)) {
            e.preventDefault();
            if (player.paused) {
                player.play().catch(function () {});
                flashHud("Phát");
            } else {
                player.pause();
                flashHud("Tạm dừng");
            }
        } else if (key === "j" || (e.key === "ArrowLeft" && !onVideo)) {
            e.preventDefault();
            player.currentTime = Math.max(0, (player.currentTime || 0) - 10);
            flashHud("-10 giây");
        } else if (key === "l" || (e.key === "ArrowRight" && !onVideo)) {
            e.preventDefault();
            const maxT = Number.isFinite(player.duration) ? player.duration : (player.currentTime || 0) + 10;
            player.currentTime = Math.min(maxT, (player.currentTime || 0) + 10);
            flashHud("+10 giây");
        } else if (e.key === "ArrowUp" && !onVideo) {
            e.preventDefault();
            player.volume = Math.min(1, Math.round((player.volume + 0.1) * 10) / 10);
            player.muted = false;
            flashHud("Âm lượng " + Math.round(player.volume * 100) + "%");
        } else if (e.key === "ArrowDown" && !onVideo) {
            e.preventDefault();
            player.volume = Math.max(0, Math.round((player.volume - 0.1) * 10) / 10);
            flashHud("Âm lượng " + Math.round(player.volume * 100) + "%");
        } else if (key === "m") {
            e.preventDefault();
            player.muted = !player.muted;
            flashHud(player.muted ? "Đã tắt tiếng" : "Đã bật tiếng");
        } else if (key === "f") {
            e.preventDefault();
            if (document.fullscreenElement) {
                document.exitFullscreen().catch(function () {});
            } else if (stageEl && stageEl.requestFullscreen) {
                stageEl.requestFullscreen().catch(function () {
                    player.requestFullscreen().catch(function () {});
                });
            } else {
                player.requestFullscreen().catch(function () {});
            }
        } else if (key === "c") {
            e.preventDefault();
            if (activeSubKey) {
                activateTrackByKey("");
                flashHud("Phụ đề: Tắt");
            } else {
                const hasLocal = Boolean(document.getElementById("local-user-track"));
                const restoreKey = (lastShownSubKey && (lastShownSubKey === "__local__" ? hasLocal : currentSubtitles.some(function (s) { return s.key === lastShownSubKey; })))
                    ? lastShownSubKey
                    : (hasLocal ? "__local__" : (currentSubtitles[0] ? currentSubtitles[0].key : ""));
                if (restoreKey) {
                    activateTrackByKey(restoreKey);
                    flashHud("Phụ đề: Bật");
                } else {
                    flashHud("Video chưa có phụ đề");
                }
            }
        } else if (key === "t") {
            e.preventDefault();
            theaterBtn.click();
        } else if (key === "p" && !pipBtn.hidden) {
            e.preventDefault();
            pipBtn.click();
        } else if (key === "i" && !skipIntroBtn.hidden) {
            e.preventDefault();
            skipIntroBtn.click();
        } else if (key === "n" && e.shiftKey && prevEpisode) {
            e.preventDefault();
            window.location.href = "/watch/" + prevEpisode.key;
        } else if (key === "n" && !e.shiftKey && nextEpisode) {
            e.preventDefault();
            window.location.href = "/watch/" + nextEpisode.key;
        }
    });

    // Boot
    RN.initChrome({
        solidNav: true,
        shortcuts: [
            ["Phát / Tạm dừng", ["Space", "K"]],
            ["Tua lùi / tới 10 giây", ["J", "←", "→", "L"]],
            ["Tăng / Giảm âm lượng", ["↑", "↓"]],
            ["Tắt / Bật tiếng", ["M"]],
            ["Toàn màn hình / Chế độ rạp", ["F", "T"]],
            ["Bật / Tắt phụ đề", ["C"]],
            ["Hình trong hình (PiP)", ["P"]],
            ["Bỏ qua giới thiệu", ["I"]],
            ["Tập tiếp theo / Tập trước", ["N", "Shift N"]],
        ],
    });

    const epKeys = isSeries ? episodes.map(function (e) { return e.key; }) : [VIDEO_KEY];
    progressMap = RN.localProgressMap(epKeys);
    loadProgress();
    renderSidebar();

    if (isSeries) {
        RN.syncProgress(epKeys, progressMap).then(function (synced) {
            progressMap = synced;
            renderSidebar();
        });
        setTimeout(function () {
            const cur = sideList.querySelector(".side-item.is-current");
            if (cur) {
                sideList.scrollTop = Math.max(0, cur.offsetTop - Math.round(sideList.clientHeight / 2) + Math.round(cur.offsetHeight / 2));
            }
        }, 120);
    }
})();
