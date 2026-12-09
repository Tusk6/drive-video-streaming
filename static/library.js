(function () {
    "use strict";

    const VIEWER_KEY = "drive_stream_viewer_id";
    const FOLDER_STATE_KEY = "drive_stream_series_open";
    const WATCHLIST_KEY = "drive_stream_watchlist";
    const PROGRESS_V2_PREFIX = "drive_stream_progress_v2_";
    const LEGACY_POS_PREFIX = "drive_stream_position_";

    const naturalCollator = new Intl.Collator("vi", { numeric: true, sensitivity: "base" });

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

    function loadJsonMap(storageKey) {
        try {
            const parsed = JSON.parse(safeGetStorage(storageKey, "{}"));
            return parsed && typeof parsed === "object" ? parsed : {};
        } catch (_err) {
            return {};
        }
    }

    // Properly folds Vietnamese diacritics AND đ/Đ -> d.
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

    function formatRemaining(position, duration) {
        if (!duration || duration <= position) return "Đang xem";
        const leftMin = Math.max(1, Math.round((duration - position) / 60));
        if (leftMin >= 60) {
            const h = Math.floor(leftMin / 60);
            const m = leftMin % 60;
            return "Còn " + h + "g " + (m > 0 ? m + "p" : "");
        }
        return "Còn " + leftMin + " phút";
    }

    function formatShortDate(iso) {
        if (!iso) return "";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return "";
        const day = String(d.getDate()).padStart(2, "0");
        const month = String(d.getMonth() + 1).padStart(2, "0");
        const year = d.getFullYear();
        return day + "/" + month + "/" + year;
    }

    function createSvg(paths, viewBox = "0 0 24 24", filled = false) {
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", viewBox);
        svg.setAttribute("class", "icon");
        svg.setAttribute("fill", filled ? "currentColor" : "none");
        svg.setAttribute("stroke", filled ? "none" : "currentColor");
        if (!filled) {
            svg.setAttribute("stroke-width", "1.9");
            svg.setAttribute("stroke-linecap", "round");
            svg.setAttribute("stroke-linejoin", "round");
        }
        svg.setAttribute("aria-hidden", "true");
        paths.forEach(function (d) {
            const p = document.createElementNS(ns, "path");
            p.setAttribute("d", d);
            svg.appendChild(p);
        });
        return svg;
    }

    const viewerId = getOrCreateViewerId();
    const initialEl = document.getElementById("initial-library");
    let library = { ok: true, error: null, movies: [], series: [] };
    try {
        library = JSON.parse(initialEl ? initialEl.textContent : "{}");
    } catch (_err) {}

    // User's persistent state (never overwritten by transient search expansion).
    const openSeriesState = loadJsonMap(FOLDER_STATE_KEY);
    const savedItems = loadJsonMap(WATCHLIST_KEY);
    const progressMap = {};

    const urlParams = new URLSearchParams(window.location.search);
    const highlightedSeriesKey = urlParams.get("series") || "";
    if (highlightedSeriesKey) {
        openSeriesState[highlightedSeriesKey] = true;
        safeSetStorage(FOLDER_STATE_KEY, JSON.stringify(openSeriesState));
    }

    let activeFilter = "all";
    let activeSort = "name";
    let searchQuery = "";
    let toastTimer = null;

    const summaryEl = document.getElementById("library-summary");
    const errorBanner = document.getElementById("error-banner");
    const errorDetail = document.getElementById("error-detail");
    const continueSection = document.getElementById("continue-section");
    const continueCount = document.getElementById("continue-count");
    const continueGrid = document.getElementById("continue-grid");
    const searchInput = document.getElementById("search-input");
    const searchKbd = document.getElementById("search-kbd");
    const searchClear = document.getElementById("search-clear");
    const sortSelect = document.getElementById("sort-select");
    const filterButtons = Array.from(document.querySelectorAll(".filter-pill"));
    const moviesSection = document.getElementById("movies-section");
    const moviesList = document.getElementById("movies-list");
    const moviesVisibleCount = document.getElementById("movies-visible-count");
    const seriesSection = document.getElementById("series-section");
    const seriesList = document.getElementById("series-list");
    const seriesVisibleCount = document.getElementById("series-visible-count");
    const emptyResults = document.getElementById("empty-results");
    const emptyMessage = document.getElementById("empty-message");
    const resetFiltersBtn = document.getElementById("reset-filters-btn");
    const refreshBtn = document.getElementById("refresh-btn");
    const refreshIcon = document.getElementById("refresh-icon");
    const refreshLabel = document.getElementById("refresh-label");
    const shortcutsBtn = document.getElementById("shortcuts-btn");
    const shortcutsModal = document.getElementById("shortcuts-modal");
    const closeShortcutsBtn = document.getElementById("close-shortcuts");
    const toastEl = document.getElementById("toast");

    function showToast(message) {
        if (!toastEl) return;
        toastEl.textContent = message;
        toastEl.hidden = false;
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            toastEl.hidden = true;
        }, 2800);
    }

    function readLocalProgressForVideo(key) {
        try {
            const rawV2 = safeGetStorage(PROGRESS_V2_PREFIX + key, "");
            if (rawV2) {
                const parsed = JSON.parse(rawV2);
                if (parsed && typeof parsed === "object") {
                    return {
                        position: Number(parsed.position || 0),
                        duration: Number(parsed.duration || 0),
                        updated_at: Number(parsed.updated_at || 0),
                        completed: Boolean(parsed.completed),
                    };
                }
            }
            const legacy = parseFloat(safeGetStorage(LEGACY_POS_PREFIX + key, "0"));
            if (Number.isFinite(legacy) && legacy > 0) {
                return { position: legacy, duration: 0, updated_at: 1, completed: false };
            }
        } catch (_err) {}
        return null;
    }

    function hydrateLocalProgress() {
        const allVideos = getAllVideos();
        allVideos.forEach(function (v) {
            const local = readLocalProgressForVideo(v.key);
            if (local) {
                progressMap[v.key] = local;
            }
        });
    }

    async function fetchServerProgress() {
        try {
            const res = await fetch("/api/progress?viewer_id=" + encodeURIComponent(viewerId));
            if (!res.ok) return;
            const data = await res.json();
            const serverItems = (data && data.items) || {};
            Object.keys(serverItems).forEach(function (key) {
                const srv = serverItems[key];
                const cur = progressMap[key];
                if (!cur || Number(srv.updated_at || 0) >= Number(cur.updated_at || 0)) {
                    progressMap[key] = {
                        position: Number(srv.position || 0),
                        duration: Number(srv.duration || 0),
                        updated_at: Number(srv.updated_at || 0),
                        completed: Boolean(srv.completed),
                    };
                }
            });
            renderAll();
        } catch (_err) {}
    }

    function getAllVideos() {
        const list = [];
        (library.movies || []).forEach(function (m) {
            list.push(Object.assign({}, m, { type: "movie" }));
        });
        (library.series || []).forEach(function (s) {
            (s.episodes || []).forEach(function (ep) {
                list.push(Object.assign({}, ep, {
                    type: "episode",
                    series_key: s.key,
                    series_name: s.name,
                }));
            });
        });
        return list;
    }

    function getVideoState(videoKey) {
        const p = progressMap[videoKey];
        if (!p) return { status: "unwatched", percent: 0, position: 0, duration: 0, updated_at: 0 };
        if (p.completed || (p.duration > 0 && p.position === 0 && p.updated_at > 0)) {
            return { status: "done", percent: 100, position: 0, duration: p.duration, updated_at: p.updated_at };
        }
        if (p.position > 5) {
            const pct = p.duration > 0 ? Math.min(98, Math.max(4, Math.round((p.position / p.duration) * 100))) : 25;
            return {
                status: "watching",
                percent: pct,
                position: p.position,
                duration: p.duration,
                updated_at: p.updated_at || 1,
            };
        }
        return { status: "unwatched", percent: 0, position: 0, duration: p.duration || 0, updated_at: p.updated_at || 0 };
    }

    function isSaved(key) {
        return Boolean(savedItems[key]);
    }

    function toggleSaved(key, label) {
        if (savedItems[key]) {
            delete savedItems[key];
            showToast("Đã bỏ lưu: " + label);
        } else {
            savedItems[key] = Date.now();
            showToast("Đã lưu vào danh sách: " + label);
        }
        safeSetStorage(WATCHLIST_KEY, JSON.stringify(savedItems));
        renderAll();
    }

    async function dismissContinueWatching(video) {
        delete progressMap[video.key];
        safeRemoveStorage(PROGRESS_V2_PREFIX + video.key);
        safeRemoveStorage(LEGACY_POS_PREFIX + video.key);
        renderAll();
        showToast("Đã ẩn khỏi Tiếp tục xem");
        try {
            await fetch(
                "/api/progress/" + encodeURIComponent(video.key) + "?viewer_id=" + encodeURIComponent(viewerId),
                { method: "DELETE" }
            );
        } catch (_err) {}
    }

    function sortItems(items, mode) {
        const copy = items.slice();
        if (mode === "recent") {
            copy.sort(function (a, b) {
                const cmp = String(b.modified_time || "").localeCompare(String(a.modified_time || ""));
                return cmp !== 0 ? cmp : naturalCollator.compare(a.name, b.name);
            });
        } else if (mode === "size") {
            copy.sort(function (a, b) {
                const sizeA = Number(a.total_size !== undefined ? a.total_size : a.size || 0);
                const sizeB = Number(b.total_size !== undefined ? b.total_size : b.size || 0);
                return sizeB !== sizeA ? sizeB - sizeA : naturalCollator.compare(a.name, b.name);
            });
        } else {
            copy.sort(function (a, b) {
                return naturalCollator.compare(a.name, b.name);
            });
        }
        return copy;
    }

    function buildBookmarkButton(itemKey, itemTitle) {
        const saved = isSaved(itemKey);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "bookmark-btn" + (saved ? " is-saved" : "");
        btn.title = saved ? "Bỏ lưu" : "Lưu vào danh sách";
        btn.setAttribute("aria-label", btn.title);
        btn.appendChild(
            createSvg(["M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"], "0 0 24 24", saved)
        );
        btn.addEventListener("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            toggleSaved(itemKey, itemTitle);
        });
        return btn;
    }

    function buildMediaRow(item, options) {
        const opts = options || {};
        const state = getVideoState(item.key);
        const li = document.createElement("li");
        li.className = "media-row" + (opts.isEpisode ? " episode-row" : "");

        const link = document.createElement("a");
        link.className = "media-main";
        link.href = "/watch/" + item.key;

        if (opts.episodeNumber !== undefined) {
            const idxSpan = document.createElement("span");
            idxSpan.className = "ep-index";
            idxSpan.textContent = String(opts.episodeNumber).padStart(2, "0");
            link.appendChild(idxSpan);
        }

        const dot = document.createElement("span");
        if (state.status === "done") {
            dot.className = "status-dot is-done";
            dot.appendChild(createSvg(["M20 6L9 17l-5-5"]));
        } else if (state.status === "watching") {
            dot.className = "status-dot is-watching";
            dot.appendChild(createSvg(["M8 5v14l11-7z"], "0 0 24 24", true));
        } else {
            dot.className = "status-dot";
            dot.appendChild(createSvg(["M8 5v14l11-7z"], "0 0 24 24", true));
        }
        link.appendChild(dot);

        const titleGroup = document.createElement("div");
        titleGroup.className = "media-title-group";

        const titleLine = document.createElement("div");
        titleLine.className = "media-title-line";

        const titleSpan = document.createElement("span");
        titleSpan.className = "media-title";
        titleSpan.textContent = item.title || item.name;
        titleLine.appendChild(titleSpan);

        if (item.subtitles && item.subtitles.length > 0) {
            const ccTag = document.createElement("span");
            ccTag.className = "tag tag-cc";
            ccTag.textContent = "CC";
            ccTag.title = "Có sẵn phụ đề trên Google Drive";
            titleLine.appendChild(ccTag);
        }

        if (item.ext) {
            const extTag = document.createElement("span");
            extTag.className = "tag";
            extTag.textContent = item.ext;
            titleLine.appendChild(extTag);
        }

        titleGroup.appendChild(titleLine);

        if (state.status === "watching") {
            const progWrap = document.createElement("div");
            progWrap.className = "inline-progress";

            const bar = document.createElement("div");
            bar.className = "inline-progress-bar";
            const fill = document.createElement("div");
            fill.className = "progress-fill";
            fill.style.width = state.percent + "%";
            bar.appendChild(fill);

            const txt = document.createElement("span");
            txt.className = "inline-progress-text";
            txt.textContent = state.duration > 0
                ? formatTime(state.position) + " / " + formatTime(state.duration)
                : "Đang xem từ " + formatTime(state.position);

            progWrap.appendChild(bar);
            progWrap.appendChild(txt);
            titleGroup.appendChild(progWrap);
        }

        link.appendChild(titleGroup);
        li.appendChild(link);

        const aside = document.createElement("div");
        aside.className = "media-aside";

        if (state.status === "done") {
            const doneSpan = document.createElement("span");
            doneSpan.className = "meta-done-label";
            doneSpan.textContent = "Đã xem";
            aside.appendChild(doneSpan);
        }

        const dateStr = formatShortDate(item.modified_time);
        if (dateStr && !opts.isEpisode) {
            const dSpan = document.createElement("span");
            dSpan.className = "meta-date";
            dSpan.textContent = dateStr;
            aside.appendChild(dSpan);
        }

        const sizeStr = formatBytes(item.size);
        if (sizeStr) {
            const sSpan = document.createElement("span");
            sSpan.className = "meta-size";
            sSpan.textContent = sizeStr;
            aside.appendChild(sSpan);
        }

        if (!opts.isEpisode) {
            aside.appendChild(buildBookmarkButton(item.key, item.title || item.name));
        }

        li.appendChild(aside);
        return li;
    }

    function renderContinueWatching() {
        const candidates = [];
        getAllVideos().forEach(function (video) {
            const state = getVideoState(video.key);
            if (state.status === "watching") {
                candidates.push({ video: video, state: state });
            }
        });

        candidates.sort(function (a, b) {
            return (b.state.updated_at || 0) - (a.state.updated_at || 0);
        });

        const topItems = candidates.slice(0, 6);
        continueGrid.innerHTML = "";

        if (topItems.length === 0) {
            continueSection.hidden = true;
            return candidates.length;
        }

        continueSection.hidden = false;
        continueCount.textContent = candidates.length + " video đang xem dở";

        topItems.forEach(function (entry) {
            const v = entry.video;
            const st = entry.state;

            const card = document.createElement("article");
            card.className = "resume-ticket";

            const top = document.createElement("div");
            top.className = "resume-top";

            const link = document.createElement("a");
            link.className = "resume-link";
            link.href = "/watch/" + v.key;

            const badge = document.createElement("span");
            badge.className = "resume-play-badge";
            badge.appendChild(createSvg(["M8 5v14l11-7z"], "0 0 24 24", true));
            link.appendChild(badge);

            const textWrap = document.createElement("div");
            textWrap.className = "resume-text";

            if (v.series_name) {
                const seriesLabel = document.createElement("span");
                seriesLabel.className = "resume-series";
                seriesLabel.textContent = v.series_name + (v.season ? " / " + v.season : "");
                textWrap.appendChild(seriesLabel);
            }

            const title = document.createElement("span");
            title.className = "resume-title";
            title.textContent = v.title || v.name;
            textWrap.appendChild(title);

            link.appendChild(textWrap);
            top.appendChild(link);

            const removeBtn = document.createElement("button");
            removeBtn.type = "button";
            removeBtn.className = "resume-remove";
            removeBtn.title = "Ẩn khỏi Tiếp tục xem";
            removeBtn.setAttribute("aria-label", removeBtn.title);
            removeBtn.appendChild(createSvg(["M18 6L6 18", "M6 6l12 12"]));
            removeBtn.addEventListener("click", function () {
                dismissContinueWatching(v);
            });
            top.appendChild(removeBtn);
            card.appendChild(top);

            const bottom = document.createElement("div");
            const meta = document.createElement("div");
            meta.className = "resume-meta";

            const remain = document.createElement("span");
            remain.textContent = formatRemaining(st.position, st.duration);
            meta.appendChild(remain);

            const timecode = document.createElement("span");
            timecode.className = "mono";
            timecode.textContent = st.duration > 0
                ? formatTime(st.position) + " / " + formatTime(st.duration)
                : formatTime(st.position);
            meta.appendChild(timecode);
            bottom.appendChild(meta);

            const track = document.createElement("div");
            track.className = "progress-track";
            track.style.marginTop = "7px";
            const fill = document.createElement("div");
            fill.className = "progress-fill";
            fill.style.width = st.percent + "%";
            track.appendChild(fill);
            bottom.appendChild(track);

            card.appendChild(bottom);
            continueGrid.appendChild(card);
        });

        return candidates.length;
    }

    function renderSummaryAndBanner() {
        const movieCount = (library.movies || []).length;
        const seriesCount = (library.series || []).length;
        const epCount = (library.series || []).reduce(function (acc, s) {
            return acc + (s.episodes ? s.episodes.length : 0);
        }, 0);

        summaryEl.textContent =
            movieCount + " phim lẻ, " + seriesCount + " phim bộ (" + epCount + " tập)";

        if (library.ok === false && library.error) {
            errorBanner.hidden = false;
            errorDetail.textContent = library.error;
        } else {
            errorBanner.hidden = true;
        }
    }

    function updateFilterCounts() {
        const movies = library.movies || [];
        const series = library.series || [];

        let watchingTotal = 0;
        let savedTotal = 0;

        movies.forEach(function (m) {
            if (getVideoState(m.key).status === "watching") watchingTotal += 1;
            if (isSaved(m.key)) savedTotal += 1;
        });

        series.forEach(function (s) {
            const hasWatchingEp = (s.episodes || []).some(function (ep) {
                return getVideoState(ep.key).status === "watching";
            });
            if (hasWatchingEp) watchingTotal += 1;
            if (isSaved(s.key)) savedTotal += 1;
        });

        document.getElementById("count-all").textContent = String(movies.length + series.length);
        document.getElementById("count-movies").textContent = String(movies.length);
        document.getElementById("count-series").textContent = String(series.length);
        document.getElementById("count-watching").textContent = String(watchingTotal);
        document.getElementById("count-saved").textContent = String(savedTotal);
    }

    function renderCatalogue() {
        const q = normalizeSearch(searchQuery.trim());
        const showMoviesTab = activeFilter !== "series";
        const showSeriesTab = activeFilter !== "movies";

        // Filter & sort movies
        const sortedMovies = sortItems(library.movies || [], activeSort);
        const visibleMovies = sortedMovies.filter(function (movie) {
            if (!showMoviesTab) return false;
            const st = getVideoState(movie.key);
            if (activeFilter === "watching" && st.status !== "watching") return false;
            if (activeFilter === "saved" && !isSaved(movie.key)) return false;
            if (!q) return true;
            const haystack = normalizeSearch(movie.name + " " + (movie.ext || ""));
            return haystack.includes(q);
        });

        moviesList.innerHTML = "";
        visibleMovies.forEach(function (movie) {
            moviesList.appendChild(buildMediaRow(movie, { isEpisode: false }));
        });
        moviesSection.hidden = visibleMovies.length === 0;
        moviesVisibleCount.textContent = visibleMovies.length + " phim";

        // Filter & sort series
        const sortedSeries = sortItems(library.series || [], activeSort);
        let visibleSeriesCount = 0;
        seriesList.innerHTML = "";

        sortedSeries.forEach(function (show) {
            if (!showSeriesTab) return;
            const episodes = show.episodes || [];
            const watchingEpisodes = episodes.filter(function (ep) {
                return getVideoState(ep.key).status === "watching";
            });
            if (activeFilter === "watching" && watchingEpisodes.length === 0) return;
            if (activeFilter === "saved" && !isSaved(show.key)) return;

            const seriesNameMatches = !q || normalizeSearch(show.name).includes(q);
            const matchingEpisodes = episodes.filter(function (ep) {
                if (!q || seriesNameMatches) return true;
                return normalizeSearch(ep.name + " " + (ep.season || "") + " " + (ep.ext || "")).includes(q);
            });

            if (q && !seriesNameMatches && matchingEpisodes.length === 0) {
                return;
            }

            visibleSeriesCount += 1;

            // Transiently expand when searching without overwriting saved openSeriesState!
            const isOpen = q ? true : Boolean(openSeriesState[show.key]);
            const card = document.createElement("li");
            card.className =
                "series-card" +
                (isOpen ? " is-open" : "") +
                (highlightedSeriesKey === show.key ? " is-highlighted" : "");
            card.dataset.seriesKey = show.key;

            const header = document.createElement("div");
            header.className = "series-header";
            header.setAttribute("role", "button");
            header.setAttribute("tabindex", "0");
            header.setAttribute("aria-expanded", isOpen ? "true" : "false");

            const left = document.createElement("div");
            left.className = "series-header-left";

            const chevron = createSvg(["M9 18l6-6-6-6"]);
            chevron.classList.add("chevron-icon");
            left.appendChild(chevron);

            const nameSpan = document.createElement("span");
            nameSpan.className = "series-name";
            nameSpan.textContent = show.name;
            left.appendChild(nameSpan);
            header.appendChild(left);

            const right = document.createElement("div");
            right.className = "series-header-right";

            // Find most recent watching episode for quick resume
            let latestWatchingEp = null;
            let latestTime = -1;
            let doneCount = 0;
            episodes.forEach(function (ep) {
                const st = getVideoState(ep.key);
                if (st.status === "done") doneCount += 1;
                if (st.status === "watching" && st.updated_at > latestTime) {
                    latestTime = st.updated_at;
                    latestWatchingEp = ep;
                }
            });

            if (latestWatchingEp) {
                const quickLink = document.createElement("a");
                quickLink.className = "series-resume-quick";
                quickLink.href = "/watch/" + latestWatchingEp.key;
                quickLink.appendChild(createSvg(["M8 5v14l11-7z"], "0 0 24 24", true));
                const qText = document.createElement("span");
                qText.textContent = "Xem tiếp " + (latestWatchingEp.title || latestWatchingEp.name);
                quickLink.appendChild(qText);
                quickLink.addEventListener("click", function (e) {
                    e.stopPropagation();
                });
                right.appendChild(quickLink);
            }

            const countBadge = document.createElement("span");
            countBadge.className = "series-progress-badge" + (doneCount > 0 ? " has-progress" : "");
            countBadge.textContent = doneCount > 0
                ? "Đã xem " + doneCount + "/" + episodes.length + " tập"
                : episodes.length + " tập";
            right.appendChild(countBadge);

            const totalBytesStr = formatBytes(show.total_size);
            if (totalBytesStr) {
                const sizeEl = document.createElement("span");
                sizeEl.className = "meta-size meta-date";
                sizeEl.textContent = totalBytesStr;
                right.appendChild(sizeEl);
            }

            right.appendChild(buildBookmarkButton(show.key, show.name));
            header.appendChild(right);

            const epUl = document.createElement("ul");
            epUl.className = "series-episodes";
            epUl.hidden = !isOpen;

            let currentSeason = null;
            matchingEpisodes.forEach(function (ep) {
                const originalIndex = episodes.indexOf(ep) + 1;
                if (ep.season && ep.season !== currentSeason) {
                    currentSeason = ep.season;
                    const sLi = document.createElement("li");
                    sLi.className = "season-divider";
                    sLi.textContent = currentSeason;
                    epUl.appendChild(sLi);
                }
                epUl.appendChild(
                    buildMediaRow(ep, {
                        isEpisode: true,
                        episodeNumber: originalIndex,
                    })
                );
            });

            function handleToggle() {
                const nextOpen = epUl.hidden;
                epUl.hidden = !nextOpen;
                card.classList.toggle("is-open", nextOpen);
                header.setAttribute("aria-expanded", nextOpen ? "true" : "false");
                // Only persist user-triggered toggles when not in an active search filter!
                if (!q) {
                    openSeriesState[show.key] = nextOpen;
                    safeSetStorage(FOLDER_STATE_KEY, JSON.stringify(openSeriesState));
                }
            }

            header.addEventListener("click", handleToggle);
            header.addEventListener("keydown", function (e) {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleToggle();
                }
            });

            card.appendChild(header);
            card.appendChild(epUl);
            seriesList.appendChild(card);
        });

        seriesSection.hidden = visibleSeriesCount === 0;
        seriesVisibleCount.textContent = visibleSeriesCount + " bộ";

        const nothingShown = visibleMovies.length === 0 && visibleSeriesCount === 0;
        emptyResults.hidden = !nothingShown;
        if (nothingShown) {
            const totalItems = (library.movies || []).length + (library.series || []).length;
            if (totalItems === 0 && library.ok !== false) {
                emptyMessage.textContent = "Thư mục Google Drive hiện chưa có tệp video nào.";
                resetFiltersBtn.hidden = true;
            } else {
                emptyMessage.textContent = "Không có mục nào khớp với tìm kiếm hoặc bộ lọc hiện tại.";
                resetFiltersBtn.hidden = (activeFilter === "all" && !q);
            }
        }
    }

    function renderAll() {
        renderSummaryAndBanner();
        renderContinueWatching();
        updateFilterCounts();
        renderCatalogue();
    }

    // Event bindings
    searchInput.addEventListener("input", function () {
        searchQuery = searchInput.value;
        const hasText = searchQuery.length > 0;
        searchClear.hidden = !hasText;
        searchKbd.hidden = hasText;
        renderCatalogue();
    });

    searchClear.addEventListener("click", function () {
        searchInput.value = "";
        searchQuery = "";
        searchClear.hidden = true;
        searchKbd.hidden = false;
        renderCatalogue();
        searchInput.focus();
    });

    sortSelect.addEventListener("change", function () {
        activeSort = sortSelect.value;
        renderCatalogue();
    });

    filterButtons.forEach(function (btn) {
        btn.addEventListener("click", function () {
            activeFilter = btn.dataset.filter || "all";
            filterButtons.forEach(function (b) {
                b.classList.toggle("is-active", b === btn);
            });
            renderCatalogue();
        });
    });

    resetFiltersBtn.addEventListener("click", function () {
        activeFilter = "all";
        searchQuery = "";
        searchInput.value = "";
        searchClear.hidden = true;
        searchKbd.hidden = false;
        filterButtons.forEach(function (b) {
            b.classList.toggle("is-active", b.dataset.filter === "all");
        });
        renderCatalogue();
    });

    refreshBtn.addEventListener("click", async function () {
        refreshBtn.disabled = true;
        refreshIcon.classList.add("spin");
        refreshLabel.textContent = "Đang quét Drive...";
        try {
            const res = await fetch("/api/refresh", { method: "POST" });
            const data = await res.json();
            if (!res.ok) {
                throw new Error((data && data.detail) || "Không thể làm mới thư viện");
            }
            if (data.library) {
                library = Object.assign({ ok: true, error: null }, data.library);
            }
            renderAll();
            if (data.throttled) {
                showToast("Thư viện vừa được cập nhật (chờ " + data.retry_after + "s để quét lại)");
            } else {
                showToast("Đã đồng bộ: " + data.movies + " phim lẻ, " + data.series + " phim bộ");
            }
        } catch (err) {
            showToast(err.message || "Lỗi kết nối khi làm mới thư viện");
        } finally {
            refreshBtn.disabled = false;
            refreshIcon.classList.remove("spin");
            refreshLabel.textContent = "Làm mới thư viện";
        }
    });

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
        const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
            e.preventDefault();
            searchInput.focus();
            searchInput.select();
            return;
        }

        if (e.key === "Escape") {
            if (!shortcutsModal.hidden) {
                closeModal();
                return;
            }
            if (inInput && searchInput.value) {
                searchClear.click();
                return;
            }
        }

        if (!inInput && e.key === "/") {
            e.preventDefault();
            searchInput.focus();
        } else if (!inInput && e.key === "?") {
            e.preventDefault();
            if (shortcutsModal.hidden) openModal();
            else closeModal();
        }
    });

    // Initial render + async server progress sync
    hydrateLocalProgress();
    renderAll();
    fetchServerProgress();

    if (highlightedSeriesKey) {
        const cardEl = document.querySelector('[data-series-key="' + highlightedSeriesKey + '"]');
        if (cardEl) {
            setTimeout(function () {
                cardEl.scrollIntoView({ behavior: "smooth", block: "center" });
            }, 80);
        }
    }
})();
