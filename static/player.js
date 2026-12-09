(function () {
    "use strict";

    const VIEWER_KEY = "drive_stream_viewer_id";
    const WATCHLIST_KEY = "drive_stream_watchlist";
    const THEATER_KEY = "drive_stream_theater_mode";
    const SPEED_KEY = "drive_stream_playback_speed";
    const AUTONEXT_KEY = "drive_stream_autonext";
    const PROGRESS_V2_PREFIX = "drive_stream_progress_v2_";
    const LEGACY_POS_PREFIX = "drive_stream_position_";

    function safeGetStorage(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw === null ? fallback : raw;
        } catch (_err) {
            return fallback;
        }
    }

    function safeSetStorage(key, value) {
        try {
            localStorage.setItem(key, value);
        } catch (_err) {}
    }

    function safeRemoveStorage(key) {
        try {
            localStorage.removeItem(key);
        } catch (_err) {}
    }

    function getOrCreateViewerId() {
        let id = safeGetStorage(VIEWER_KEY, "");
        if (!id) {
            id = (window.crypto && crypto.randomUUID)
                ? crypto.randomUUID()
                : String(Date.now()) + "_" + Math.random().toString(36).slice(2);
            safeSetStorage(VIEWER_KEY, id);
        }
        return id;
    }

    function loadJsonMap(key) {
        try {
            const parsed = JSON.parse(safeGetStorage(key, "{}"));
            return parsed && typeof parsed === "object" ? parsed : {};
        } catch (_err) {
            return {};
        }
    }

    function normalizeSearch(value) {
        return String(value || "")
            .toLocaleLowerCase("vi-VN")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/đ/g, "d");
    }

    function formatBytes(bytes) {
        const n = Number(bytes || 0);
        if (!n || n <= 0) return "";
        const units = ["B", "KB", "MB", "GB", "TB"];
        let idx = 0;
        let val = n;
        while (val >= 1024 && idx < units.length - 1) {
            val /= 1024;
            idx += 1;
        }
        const digits = val >= 100 || idx <= 1 ? 0 : val >= 10 ? 1 : 2;
        return val.toFixed(digits) + " " + units[idx];
    }

    function formatTime(seconds) {
        const total = Math.max(0, Math.floor(Number(seconds || 0)));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        return (h > 0 ? h + ":" : "") + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
    }

    function convertSrtToWebVtt(rawText) {
        const clean = String(rawText || "")
            .replace(/^\uFEFF/, "")
            .replace(/\r\n/g, "\n")
            .replace(/\r/g, "\n")
            .trim();
        if (clean.startsWith("WEBVTT")) {
            return clean + "\n";
        }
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

    const ctxEl = document.getElementById("watch-context");
    const ctx = JSON.parse(ctxEl ? ctxEl.textContent : "{}");
    const video = ctx.video || {};
    const series = ctx.series || null;
    const prevEpisode = ctx.prev_episode || null;
    const nextEpisode = ctx.next_episode || null;
    const VIDEO_KEY = video.key;

    const viewerId = getOrCreateViewerId();
    const progressStorageKey = PROGRESS_V2_PREFIX + VIDEO_KEY;
    const legacyStorageKey = LEGACY_POS_PREFIX + VIDEO_KEY;

    const player = document.getElementById("player");
    const stageHud = document.getElementById("stage-hud");
    const autonextCard = document.getElementById("autonext-card");
    const autonextCountdown = document.getElementById("autonext-countdown");
    const autonextTitle = document.getElementById("autonext-title");
    const autonextGo = document.getElementById("autonext-go");
    const autonextCancel = document.getElementById("autonext-cancel");

    const seriesCrumbSep = document.getElementById("series-crumb-sep");
    const seriesCrumbLink = document.getElementById("series-crumb-link");
    const currentCrumb = document.getElementById("current-crumb");
    const theaterBtn = document.getElementById("theater-btn");
    const shortcutsBtn = document.getElementById("shortcuts-btn");
    const shortcutsModal = document.getElementById("shortcuts-modal");
    const closeShortcutsBtn = document.getElementById("close-shortcuts");

    const videoHeading = document.getElementById("video-heading");
    const videoFormat = document.getElementById("video-format");
    const videoSize = document.getElementById("video-size");
    const progressStatus = document.getElementById("progress-status");
    const bookmarkBtn = document.getElementById("bookmark-btn");
    const bookmarkLabel = document.getElementById("bookmark-label");
    const restartBtn = document.getElementById("restart-btn");

    const prevEpBtn = document.getElementById("prev-ep-btn");
    const nextEpBtn = document.getElementById("next-ep-btn");
    const autonextToggle = document.getElementById("autonext-toggle");
    const speedSelect = document.getElementById("speed-select");
    const localSubInput = document.getElementById("local-sub-input");
    const localSubBtn = document.getElementById("local-sub-btn");
    const pipBtn = document.getElementById("pip-btn");
    const externalBtn = document.getElementById("external-btn");
    const externalPanel = document.getElementById("external-panel");
    const externalNote = document.getElementById("external-note");
    const streamUrlInput = document.getElementById("stream-url-input");
    const copyStreamBtn = document.getElementById("copy-stream-btn");
    const openVlcBtn = document.getElementById("open-vlc-btn");
    const downloadFileBtn = document.getElementById("download-file-btn");

    const episodesPanel = document.getElementById("episodes-panel");
    const seriesHeading = document.getElementById("series-heading");
    const seriesEpSummary = document.getElementById("series-ep-summary");
    const epFilterInput = document.getElementById("ep-filter-input");
    const episodeGrid = document.getElementById("episode-grid");
    const toastEl = document.getElementById("toast");

    let hudTimer = null;
    let toastTimer = null;
    let autonextTimer = null;
    let lastSavedMs = 0;
    let localSubBlobUrl = null;
    let seriesProgressMap = {};
    let autoNextEnabled = safeGetStorage(AUTONEXT_KEY, "1") !== "0";

    function showToast(msg) {
        toastEl.textContent = msg;
        toastEl.hidden = false;
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            toastEl.hidden = true;
        }, 2600);
    }

    function flashHud(msg) {
        stageHud.textContent = msg;
        stageHud.classList.add("is-visible");
        if (hudTimer) clearTimeout(hudTimer);
        hudTimer = setTimeout(function () {
            stageHud.classList.remove("is-visible");
        }, 780);
    }

    // Header & Breadcrumbs
    currentCrumb.textContent = video.title || video.name || "";
    if (series) {
        seriesCrumbSep.hidden = false;
        seriesCrumbLink.hidden = false;
        seriesCrumbLink.textContent = series.name;
        seriesCrumbLink.href = "/?series=" + encodeURIComponent(series.key);
        videoHeading.textContent =
            series.name + " — " + (video.season ? video.season + ": " : "") + (video.title || video.name);
    } else {
        videoHeading.textContent = video.title || video.name || "";
    }

    videoFormat.textContent = video.ext || "VIDEO";
    videoSize.textContent = formatBytes(video.size);

    // Theater Mode
    function applyTheaterMode(enabled) {
        document.body.classList.toggle("theater-mode", enabled);
        theaterBtn.classList.toggle("btn-active", enabled);
        safeSetStorage(THEATER_KEY, enabled ? "1" : "0");
    }
    applyTheaterMode(safeGetStorage(THEATER_KEY, "0") === "1");
    theaterBtn.addEventListener("click", function () {
        const next = !document.body.classList.contains("theater-mode");
        applyTheaterMode(next);
        flashHud(next ? "Chế độ rạp: Bật" : "Chế độ rạp: Tắt");
    });

    // Watchlist Bookmark (saves series if episode, otherwise movie)
    const bookmarkTargetKey = series ? series.key : VIDEO_KEY;
    const bookmarkTargetTitle = series ? series.name : (video.title || video.name);
    function syncBookmarkUi() {
        const map = loadJsonMap(WATCHLIST_KEY);
        const saved = Boolean(map[bookmarkTargetKey]);
        bookmarkBtn.classList.toggle("btn-active", saved);
        bookmarkLabel.textContent = saved ? "Đã lưu" : (series ? "Lưu phim bộ" : "Lưu phim");
    }
    syncBookmarkUi();
    bookmarkBtn.addEventListener("click", function () {
        const map = loadJsonMap(WATCHLIST_KEY);
        if (map[bookmarkTargetKey]) {
            delete map[bookmarkTargetKey];
            showToast("Đã bỏ lưu: " + bookmarkTargetTitle);
        } else {
            map[bookmarkTargetKey] = Date.now();
            showToast("Đã lưu: " + bookmarkTargetTitle);
        }
        safeSetStorage(WATCHLIST_KEY, JSON.stringify(map));
        syncBookmarkUi();
    });

    // Video Source & Automatic Google Drive Subtitles
    player.src = "/video/" + VIDEO_KEY;
    if (Array.isArray(video.subtitles) && video.subtitles.length > 0) {
        video.subtitles.forEach(function (sub, idx) {
            const track = document.createElement("track");
            track.kind = "subtitles";
            track.label = sub.label || ("Phụ đề " + (idx + 1));
            track.srclang = sub.lang || "vi";
            track.src = "/api/subtitle/" + encodeURIComponent(sub.key) + ".vtt";
            if (idx === 0) {
                track.default = true;
            }
            player.appendChild(track);
        });
    }

    // Playback Speed Persistence
    const savedSpeed = parseFloat(safeGetStorage(SPEED_KEY, "1"));
    if (Number.isFinite(savedSpeed) && savedSpeed >= 0.5 && savedSpeed <= 3) {
        speedSelect.value = String(savedSpeed);
        player.playbackRate = savedSpeed;
    }
    player.addEventListener("loadedmetadata", function () {
        const spd = parseFloat(speedSelect.value || "1");
        if (Number.isFinite(spd)) player.playbackRate = spd;
    });
    speedSelect.addEventListener("change", function () {
        const spd = parseFloat(speedSelect.value || "1");
        if (Number.isFinite(spd)) {
            player.playbackRate = spd;
            safeSetStorage(SPEED_KEY, String(spd));
            flashHud("Tốc độ " + spd + "x");
        }
    });

    // Local Subtitle Loader (.srt / .vtt -> WebVTT Blob)
    localSubBtn.addEventListener("click", function () {
        localSubInput.click();
    });

    localSubInput.addEventListener("change", async function () {
        const file = localSubInput.files && localSubInput.files[0];
        if (!file) return;
        try {
            const buffer = await file.arrayBuffer();
            let text = "";
            const bytes = new Uint8Array(buffer);
            if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
                const enc = bytes[0] === 0xff ? "utf-16le" : "utf-16be";
                text = new TextDecoder(enc).decode(buffer);
            } else {
                text = new TextDecoder("utf-8").decode(buffer);
            }
            const vtt = convertSrtToWebVtt(text);
            if (localSubBlobUrl) URL.revokeObjectURL(localSubBlobUrl);
            localSubBlobUrl = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));

            // Disable existing text tracks and attach the newly selected track
            Array.from(player.textTracks).forEach(function (t) {
                t.mode = "disabled";
            });
            const existingLocal = document.getElementById("local-user-track");
            if (existingLocal) existingLocal.remove();

            const track = document.createElement("track");
            track.id = "local-user-track";
            track.kind = "subtitles";
            track.label = "Phụ đề rời: " + file.name;
            track.srclang = "vi";
            track.src = localSubBlobUrl;
            track.default = true;
            player.appendChild(track);

            setTimeout(function () {
                Array.from(player.textTracks).forEach(function (t) {
                    if (t.label === track.label) t.mode = "showing";
                });
            }, 60);

            localSubBtn.classList.add("btn-active");
            showToast("Đã nạp phụ đề: " + file.name);
        } catch (_err) {
            showToast("Không đọc được tệp phụ đề");
        } finally {
            localSubInput.value = "";
        }
    });

    // Picture-in-Picture
    if (document.pictureInPictureEnabled) {
        pipBtn.hidden = false;
        pipBtn.addEventListener("click", async function () {
            try {
                if (document.pictureInPictureElement) {
                    await document.exitPictureInPicture();
                } else {
                    await player.requestPictureInPicture();
                }
            } catch (_err) {
                showToast("Không thể bật Hình trong hình lúc này");
            }
        });
    }

    // External Stream / VLC / Codec Error Handling
    const streamUrl = window.location.origin + "/video/" + VIDEO_KEY;
    streamUrlInput.value = streamUrl;
    openVlcBtn.href = "vlc://" + streamUrl;
    downloadFileBtn.href = "/video/" + VIDEO_KEY + "?download=1";

    externalBtn.addEventListener("click", function () {
        externalPanel.hidden = !externalPanel.hidden;
        externalBtn.classList.toggle("btn-active", !externalPanel.hidden);
    });

    copyStreamBtn.addEventListener("click", async function () {
        try {
            await navigator.clipboard.writeText(streamUrl);
            showToast("Đã sao chép liên kết stream");
        } catch (_err) {
            streamUrlInput.select();
            document.execCommand("copy");
            showToast("Đã sao chép liên kết stream");
        }
    });

    player.addEventListener("error", function () {
        externalPanel.hidden = false;
        externalPanel.classList.add("is-warning");
        externalNote.textContent =
            "Trình duyệt không giải mã được codec của tệp này (thường gặp với MKV/HEVC hoặc âm thanh AC3/DTS). Bạn có thể mở trực tiếp bằng VLC hoặc tải tệp gốc bên dưới.";
    });

    // Episode Navigation & Auto-Next
    if (prevEpisode) {
        prevEpBtn.hidden = false;
        prevEpBtn.href = "/watch/" + prevEpisode.key;
        prevEpBtn.title = prevEpisode.title || prevEpisode.name;
    }
    if (nextEpisode) {
        nextEpBtn.hidden = false;
        nextEpBtn.href = "/watch/" + nextEpisode.key;
        nextEpBtn.title = nextEpisode.title || nextEpisode.name;
    }
    if (series && series.episodes && series.episodes.length > 1) {
        autonextToggle.hidden = false;
        function syncAutoNextUi() {
            autonextToggle.textContent = "Tự chuyển tập: " + (autoNextEnabled ? "Bật" : "Tắt");
            autonextToggle.classList.toggle("btn-active", autoNextEnabled);
        }
        syncAutoNextUi();
        autonextToggle.addEventListener("click", function () {
            autoNextEnabled = !autoNextEnabled;
            safeSetStorage(AUTONEXT_KEY, autoNextEnabled ? "1" : "0");
            cancelAutoNext();
            syncAutoNextUi();
        });
    }

    function cancelAutoNext() {
        if (autonextTimer) {
            clearInterval(autonextTimer);
            autonextTimer = null;
        }
        autonextCard.hidden = true;
    }

    autonextCancel.addEventListener("click", cancelAutoNext);

    function startAutoNextCountdown() {
        if (!nextEpisode || !autoNextEnabled) return;
        cancelAutoNext();
        let remaining = 5;
        autonextTitle.textContent = nextEpisode.title || nextEpisode.name;
        autonextGo.href = "/watch/" + nextEpisode.key;
        autonextCountdown.textContent = "Tập tiếp theo sau " + remaining + "s";
        autonextCard.hidden = false;

        autonextTimer = setInterval(function () {
            remaining -= 1;
            if (remaining <= 0) {
                cancelAutoNext();
                window.location.href = "/watch/" + nextEpisode.key;
            } else {
                autonextCountdown.textContent = "Tập tiếp theo sau " + remaining + "s";
            }
        }, 1000);
    }

    // Accurate Timestamp-Based Resume & Progress Sync (fixes Math.max rewind bug!)
    function readLocalProgress() {
        try {
            const raw = safeGetStorage(progressStorageKey, "");
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === "object") {
                    return {
                        position: Number(parsed.position || 0),
                        duration: Number(parsed.duration || 0),
                        updated_at: Number(parsed.updated_at || 0),
                        completed: Boolean(parsed.completed),
                    };
                }
            }
            const legacy = parseFloat(safeGetStorage(legacyStorageKey, "0"));
            if (Number.isFinite(legacy) && legacy > 0) {
                return { position: legacy, duration: 0, updated_at: 1, completed: false };
            }
        } catch (_err) {}
        return { position: 0, duration: 0, updated_at: 0, completed: false };
    }

    function writeLocalProgress(position, duration, completed, updatedAtSec) {
        const record = {
            position: position,
            duration: duration,
            completed: Boolean(completed),
            updated_at: updatedAtSec || Math.floor(Date.now() / 1000),
        };
        safeSetStorage(progressStorageKey, JSON.stringify(record));
        safeRemoveStorage(legacyStorageKey);
        seriesProgressMap[VIDEO_KEY] = record;
    }

    async function loadProgress() {
        const local = readLocalProgress();
        let chosen = local;

        try {
            const response = await fetch(
                "/api/progress/" + encodeURIComponent(VIDEO_KEY) + "?viewer_id=" + encodeURIComponent(viewerId)
            );
            if (response.ok) {
                const srv = await response.json();
                const srvTime = Number(srv.updated_at || 0);
                const locTime = Number(local.updated_at || 0);
                if (srvTime >= locTime && srvTime > 0) {
                    chosen = {
                        position: Number(srv.position || 0),
                        duration: Number(srv.duration || 0),
                        updated_at: srvTime,
                        completed: Boolean(srv.completed),
                    };
                    writeLocalProgress(chosen.position, chosen.duration, chosen.completed, srvTime);
                }
            }
        } catch (_err) {}

        function applyResumePosition() {
            const pos = Number(chosen.position || 0);
            if (!chosen.completed && pos > 5 && (!Number.isFinite(player.duration) || pos < player.duration - 5)) {
                player.currentTime = pos;
                progressStatus.textContent = "Tiếp tục từ " + formatTime(pos);
            } else if (chosen.completed) {
                progressStatus.textContent = "Đã xem trước đó — phát từ đầu";
            } else {
                progressStatus.textContent = "Sẵn sàng phát";
            }
        }

        if (player.readyState >= 1) {
            applyResumePosition();
        } else {
            player.addEventListener("loadedmetadata", applyResumePosition, { once: true });
        }
    }

    async function saveProgress(force, explicitPosition, markCompleted) {
        if (!Number.isFinite(player.currentTime) && explicitPosition === undefined) return;
        const position = explicitPosition !== undefined ? explicitPosition : player.currentTime;
        const duration = Number.isFinite(player.duration) ? player.duration : 0;
        const nowSec = Math.floor(Date.now() / 1000);
        const isCompleted = Boolean(markCompleted || (duration > 0 && position >= Math.max(duration - 2, 0)));
        const effectivePos = isCompleted ? 0 : position;

        writeLocalProgress(effectivePos, duration, isCompleted, nowSec);

        const nowMs = Date.now();
        if (!force && nowMs - lastSavedMs < 2000) return;
        lastSavedMs = nowMs;

        const payload = JSON.stringify({
            viewer_id: viewerId,
            position: effectivePos,
            duration: duration,
            completed: isCompleted,
        });

        try {
            const res = await fetch("/api/progress/" + encodeURIComponent(VIDEO_KEY), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: payload,
                keepalive: true,
            });
            if (res.ok) {
                progressStatus.textContent = isCompleted
                    ? "Đã hoàn thành"
                    : "Đã lưu tại " + formatTime(effectivePos);
            }
        } catch (_err) {}
    }

    restartBtn.addEventListener("click", function () {
        cancelAutoNext();
        player.currentTime = 0;
        saveProgress(true, 0, false);
        progressStatus.textContent = "Đặt lại về 00:00";
        player.play().catch(function () {});
        flashHud("Phát lại từ đầu");
    });

    player.addEventListener("timeupdate", function () {
        saveProgress(false);
    });

    player.addEventListener("seeked", function () {
        cancelAutoNext();
        saveProgress(true);
    });

    player.addEventListener("pause", function () {
        if (!player.ended) saveProgress(true);
    });

    player.addEventListener("ended", function () {
        saveProgress(true, 0, true);
        renderEpisodesGrid();
        startAutoNextCountdown();
    });

    window.addEventListener("beforeunload", function () {
        if (!Number.isFinite(player.currentTime)) return;
        const pos = player.ended ? 0 : (player.currentTime || 0);
        const dur = Number.isFinite(player.duration) ? player.duration : 0;
        writeLocalProgress(pos, dur, player.ended, Math.floor(Date.now() / 1000));
        const payload = JSON.stringify({
            viewer_id: viewerId,
            position: pos,
            duration: dur,
            completed: Boolean(player.ended),
        });
        if (navigator.sendBeacon) {
            navigator.sendBeacon(
                "/api/progress/" + encodeURIComponent(VIDEO_KEY),
                new Blob([payload], { type: "application/json" })
            );
        }
    });

    // Series Episode Panel on Watch Page
    function renderEpisodesGrid() {
        if (!series || !Array.isArray(series.episodes)) {
            episodesPanel.hidden = true;
            return;
        }
        episodesPanel.hidden = false;
        seriesHeading.textContent = series.name;
        seriesEpSummary.textContent = series.episodes.length + " tập";

        const q = normalizeSearch(epFilterInput.value.trim());
        episodeGrid.innerHTML = "";

        series.episodes.forEach(function (ep, index) {
            if (q && !normalizeSearch(ep.name + " " + (ep.season || "")).includes(q)) {
                return;
            }
            const isCurrent = ep.key === VIDEO_KEY;
            const prog = seriesProgressMap[ep.key];
            const isDone = prog && (prog.completed || (prog.duration > 0 && prog.position === 0 && prog.updated_at > 0));
            const isWatching = prog && !isDone && prog.position > 5;

            const tile = document.createElement("a");
            tile.className = "ep-tile" + (isCurrent ? " is-current" : "");
            tile.href = "/watch/" + ep.key;

            const top = document.createElement("div");
            top.className = "ep-tile-top";

            const num = document.createElement("span");
            num.className = "ep-tile-num";
            num.textContent =
                "Tập " + String(index + 1).padStart(2, "0") + (ep.season ? " (" + ep.season + ")" : "");
            top.appendChild(num);

            if (isCurrent) {
                const badge = document.createElement("span");
                badge.className = "tag";
                badge.style.color = "var(--accent)";
                badge.style.borderColor = "var(--accent-border)";
                badge.textContent = "Đang phát";
                top.appendChild(badge);
            } else if (isDone) {
                const done = document.createElement("span");
                done.className = "meta-done-label";
                done.textContent = "Đã xem";
                top.appendChild(done);
            }
            tile.appendChild(top);

            const title = document.createElement("div");
            title.className = "ep-tile-title";
            title.textContent = ep.title || ep.name;
            tile.appendChild(title);

            if (isWatching && !isCurrent) {
                const pct = prog.duration > 0
                    ? Math.min(98, Math.max(5, Math.round((prog.position / prog.duration) * 100)))
                    : 25;
                const track = document.createElement("div");
                track.className = "progress-track";
                const fill = document.createElement("div");
                fill.className = "progress-fill";
                fill.style.width = pct + "%";
                track.appendChild(fill);
                tile.appendChild(track);
            }

            episodeGrid.appendChild(tile);
        });
    }

    async function loadSeriesProgress() {
        if (!series) return;
        try {
            const res = await fetch("/api/progress?viewer_id=" + encodeURIComponent(viewerId));
            if (res.ok) {
                const data = await res.json();
                seriesProgressMap = Object.assign({}, (data && data.items) || {}, seriesProgressMap);
                renderEpisodesGrid();
            }
        } catch (_err) {}
    }

    if (epFilterInput) {
        epFilterInput.addEventListener("input", renderEpisodesGrid);
    }

    // Modal & Keyboard Shortcuts
    function openModal() {
        shortcutsModal.hidden = false;
    }
    function closeModal() {
        shortcutsModal.hidden = true;
    }
    shortcutsBtn.addEventListener("click", openModal);
    closeShortcutsBtn.addEventListener("click", closeModal);
    shortcutsModal.addEventListener("click", function (e) {
        if (e.target === shortcutsModal) closeModal();
    });

    document.addEventListener("keydown", function (e) {
        const tag = (e.target && e.target.tagName) || "";
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
            if (e.key === "Escape") e.target.blur();
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        // Avoid double-triggering when native <video> element itself already has keyboard focus for Space/Arrows
        const onVideoElement = e.target === player;

        if (e.key === "Escape" && !shortcutsModal.hidden) {
            closeModal();
            return;
        }
        if (e.key === "?") {
            e.preventDefault();
            if (shortcutsModal.hidden) openModal();
            else closeModal();
            return;
        }

        const key = e.key.toLowerCase();
        if (key === "k" || (e.key === " " && !onVideoElement)) {
            e.preventDefault();
            if (player.paused) {
                player.play().catch(function () {});
                flashHud("Phát");
            } else {
                player.pause();
                flashHud("Tạm dừng");
            }
        } else if (key === "j" || (e.key === "ArrowLeft" && !onVideoElement)) {
            e.preventDefault();
            player.currentTime = Math.max(0, (player.currentTime || 0) - 10);
            flashHud("-10 giây");
        } else if (key === "l" || (e.key === "ArrowRight" && !onVideoElement)) {
            e.preventDefault();
            const maxT = Number.isFinite(player.duration) ? player.duration : (player.currentTime || 0) + 10;
            player.currentTime = Math.min(maxT, (player.currentTime || 0) + 10);
            flashHud("+10 giây");
        } else if (e.key === "ArrowUp" && !onVideoElement) {
            e.preventDefault();
            player.volume = Math.min(1, Math.round((player.volume + 0.1) * 10) / 10);
            player.muted = false;
            flashHud("Âm lượng " + Math.round(player.volume * 100) + "%");
        } else if (e.key === "ArrowDown" && !onVideoElement) {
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
            } else {
                player.requestFullscreen().catch(function () {});
            }
        } else if (key === "t") {
            e.preventDefault();
            theaterBtn.click();
        } else if (key === "p" && !pipBtn.hidden) {
            e.preventDefault();
            pipBtn.click();
        } else if (key === "n" && e.shiftKey && prevEpisode) {
            e.preventDefault();
            window.location.href = "/watch/" + prevEpisode.key;
        } else if (key === "n" && !e.shiftKey && nextEpisode) {
            e.preventDefault();
            window.location.href = "/watch/" + nextEpisode.key;
        }
    });

    // Boot
    loadProgress();
    renderEpisodesGrid();
    loadSeriesProgress();

    setTimeout(function () {
        const curTile = episodeGrid && episodeGrid.querySelector(".ep-tile.is-current");
        if (curTile) {
            curTile.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
    }, 100);
})();
