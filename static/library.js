(function () {
    "use strict";

    const RN = window.RN;
    if (!RN) return;
    const el = RN.el;
    const clear = RN.clear;
    const VIEW_MODE_KEY = "rn_catalog_view_mode";

    let library = { ok: true, error: null, titles: [] };
    try {
        library = JSON.parse(document.getElementById("initial-library").textContent || "{}");
    } catch (_err) {}
    window.__RN_LIBRARY__ = library;

    let progressMap = {};
    let activeFilter = "all";
    let activeGenre = "";
    let activeSort = RN.store.get(RN.KEYS.sort, "recent");
    let viewMode = RN.store.get(VIEW_MODE_KEY, "grid");
    let heroCandidates = [];
    let heroIndex = 0;

    // Apply URL query shortcuts (?kind=movie, ?kind=series, ?saved=1, ?genre=...)
    const params = new URLSearchParams(window.location.search);
    if (params.get("kind") === "movie") activeFilter = "movie";
    else if (params.get("kind") === "series") activeFilter = "series";
    else if (params.get("saved") === "1") activeFilter = "saved";
    if (params.get("genre")) activeGenre = params.get("genre");

    const errorWrap = document.getElementById("error-wrap");
    const errorText = document.getElementById("error-text");
    const onboardSection = document.getElementById("onboard");
    const heroSection = document.getElementById("hero");
    const heroMedia = document.getElementById("hero-media");
    const heroReason = document.getElementById("hero-reason");
    const heroTitle = document.getElementById("hero-title");
    const heroAlt = document.getElementById("hero-alt");
    const heroMeta = document.getElementById("hero-meta");
    const heroOverview = document.getElementById("hero-overview");
    const heroProgress = document.getElementById("hero-progress");
    const heroProgressBar = document.getElementById("hero-progress-bar");
    const heroProgressText = document.getElementById("hero-progress-text");
    const heroPlay = document.getElementById("hero-play");
    const heroPlayLabel = document.getElementById("hero-play-label");
    const heroDetail = document.getElementById("hero-detail");
    const heroSave = document.getElementById("hero-save");
    const heroSaveIcon = document.getElementById("hero-save-icon");
    const heroSaveLabel = document.getElementById("hero-save-label");
    const heroEdit = document.getElementById("hero-edit");
    const heroShuffle = document.getElementById("hero-shuffle");
    const heroSwitcher = document.getElementById("hero-switcher");
    const heroPoster = document.getElementById("hero-poster");

    const continueSection = document.getElementById("continue-section");
    const continueNote = document.getElementById("continue-note");
    const continueRail = document.getElementById("continue-rail");
    const recentSection = document.getElementById("recent-section");
    const recentRail = document.getElementById("recent-rail");
    const watchlistSection = document.getElementById("watchlist-section");
    const watchlistNote = document.getElementById("watchlist-note");
    const watchlistRail = document.getElementById("watchlist-rail");

    const catalogSection = document.getElementById("catalog-section");
    const catalogSummary = document.getElementById("catalog-summary");
    const filterButtons = Array.from(document.querySelectorAll(".segmented button[data-filter]"));
    const sortSelect = document.getElementById("sort-select");
    const viewGridBtn = document.getElementById("view-grid-btn");
    const viewListBtn = document.getElementById("view-list-btn");
    const genreChips = document.getElementById("genre-chips");
    const catalogGrid = document.getElementById("catalog-grid");
    const catalogList = document.getElementById("catalog-list");
    const catalogEmpty = document.getElementById("catalog-empty");
    const resetCatalogBtn = document.getElementById("reset-catalog");
    const refreshBtn = document.getElementById("refresh-btn");
    const onboardRefresh = document.getElementById("onboard-refresh");

    function allTitles() {
        return library.titles || [];
    }

    function allVideoKeys() {
        const keys = [];
        allTitles().forEach(function (t) {
            RN.titleVideoKeys(t).forEach(function (k) { keys.push(k); });
        });
        return keys;
    }

    function highlightTopNav() {
        document.querySelectorAll(".topnav-links a[data-nav]").forEach(function (a) {
            const target = a.dataset.nav;
            const on =
                (target === "all" && activeFilter === "all") ||
                (target === "movie" && activeFilter === "movie") ||
                (target === "series" && activeFilter === "series") ||
                (target === "saved" && activeFilter === "saved");
            a.classList.toggle("is-active", on);
        });
    }

    function buildMetaParts(title) {
        const parts = [];
        if (title.rating) {
            parts.push(el("span", { class: "rating" }, [RN.icon("star"), String(title.rating)]));
        }
        if (title.year) parts.push(el("span", { class: "meta-strong", text: String(title.year) }));
        if (title.kind === "series") {
            const sText = title.seasons && title.seasons.length > 1 ? title.seasons.length + " phần, " : "";
            parts.push(el("span", { text: sText + title.episode_count + " tập" }));
        } else if (title.duration) {
            parts.push(el("span", { text: RN.formatDuration(title.duration) }));
        }
        if (title.resolution) parts.push(el("span", { class: "res-tag", text: title.resolution }));
        if (title.genres && title.genres.length) {
            parts.push(el("span", { text: title.genres.slice(0, 3).join(", ") }));
        }
        return parts;
    }

    /* Hero Spotlight ------------------------------------------------------- */
    function pickHeroCandidates() {
        const titles = allTitles();
        if (!titles.length) return [];

        const scored = titles.map(function (t) {
            const tp = RN.titleProgress(t, progressMap);
            let score = 0;
            let reason = "";

            if (tp.kind === "movie" && tp.state.status === "watching") {
                score = 1000 + tp.updated_at;
                reason = "Đang xem dở";
            } else if (tp.kind === "series" && tp.started && tp.done < tp.total) {
                score = 950 + tp.updated_at;
                reason = "Xem tiếp phim bộ";
            } else if (t.backdrop || t.poster) {
                score = 400 + (t.rating ? t.rating * 10 : 0) + (RN.isNew(t.modified_time) ? 40 : 0);
                reason = RN.isNew(t.modified_time) ? "Mới thêm gần đây" : "Đề xuất nổi bật";
            } else {
                score = 100 + (RN.isNew(t.modified_time) ? 30 : 0);
                reason = RN.isNew(t.modified_time) ? "Mới cập nhật" : "Trong thư viện";
            }
            return { title: t, score: score, reason: reason };
        });

        scored.sort(function (a, b) {
            if (b.score !== a.score) return b.score - a.score;
            return String(b.title.modified_time || "").localeCompare(String(a.title.modified_time || ""));
        });
        return scored.slice(0, 5);
    }

    function renderHero() {
        const titles = allTitles();
        if (!titles.length) {
            heroSection.hidden = true;
            return;
        }
        heroCandidates = pickHeroCandidates();
        if (heroIndex >= heroCandidates.length) heroIndex = 0;
        const pick = heroCandidates[heroIndex];
        const t = pick.title;
        const action = RN.playAction(t, progressMap);
        const tp = action.tp;
        const hue = RN.hues(t.title);

        heroSection.hidden = false;
        const usingPosterFallback = !t.backdrop && Boolean(t.poster);
        heroSection.classList.toggle("is-poster-fallback", usingPosterFallback);
        heroSection.style.setProperty("--h1", hue.h1);
        heroSection.style.setProperty("--h2", hue.h2);

        clear(heroMedia);
        const bgSrc = t.backdrop || t.poster;
        if (bgSrc) {
            const bgImg = el("img", { src: bgSrc, alt: "" });
            bgImg.addEventListener("error", function () { bgImg.remove(); }, { once: true });
            heroMedia.appendChild(bgImg);
        }

        clear(heroPoster);
        heroPoster.appendChild(RN.art(t.poster || t.backdrop, t.title, { eager: true, alt: t.title }));

        heroReason.hidden = !pick.reason;
        heroReason.textContent = pick.reason;
        heroTitle.textContent = t.title;
        heroAlt.hidden = !t.alt_title;
        heroAlt.textContent = t.alt_title || "";

        clear(heroMeta);
        buildMetaParts(t).forEach(function (node) { heroMeta.appendChild(node); });

        const desc = t.overview || t.tagline || "";
        heroOverview.hidden = !desc;
        heroOverview.textContent = desc;

        if (tp.kind === "movie" && tp.state.status === "watching") {
            heroProgress.hidden = false;
            heroProgressBar.style.width = tp.state.percent + "%";
            heroProgressText.textContent =
                tp.state.duration > 0 ? RN.formatRemaining(tp.state.position, tp.state.duration) : "Từ " + RN.formatClock(tp.state.position);
        } else if (tp.kind === "series" && tp.started && tp.total > 0) {
            heroProgress.hidden = false;
            const pct = Math.max(4, Math.round((tp.done / tp.total) * 100));
            heroProgressBar.style.width = pct + "%";
            heroProgressText.textContent = "Đã xem " + tp.done + "/" + tp.total + " tập";
        } else {
            heroProgress.hidden = true;
        }

        heroPlay.href = action.href;
        heroPlayLabel.textContent = action.label + (action.detail ? " " + action.detail.trim() : "");
        heroDetail.href = "/title/" + t.key;

        const saved = RN.isSaved(t.key);
        heroSave.classList.toggle("is-on", saved);
        RN.setIcon(heroSaveIcon, saved ? "check" : "bookmark");
        heroSaveLabel.textContent = saved ? "Đã lưu" : "Lưu";
        heroSave.onclick = function () {
            const nowSaved = RN.toggleSaved(t.key);
            RN.toast(nowSaved ? "Đã lưu: " + t.title : "Đã bỏ lưu: " + t.title);
            renderAll();
        };

        if (heroEdit) {
            heroEdit.onclick = function () {
                openEditorForTitle(t);
            };
        }

        clear(heroSwitcher);
        if (heroCandidates.length > 1) {
            heroSwitcher.hidden = false;
            heroCandidates.forEach(function (cand, idx) {
                const dot = el("button", {
                    class: "hero-dot" + (idx === heroIndex ? " is-active" : ""),
                    type: "button",
                    "aria-label": "Xem đề xuất: " + cand.title.title,
                    onclick: function () {
                        heroIndex = idx;
                        renderHero();
                    },
                });
                heroSwitcher.appendChild(dot);
            });
        } else {
            heroSwitcher.hidden = true;
        }
    }

    function applyUpdatedTitle(updated) {
        if (!updated || !updated.key) return;
        const list = library.titles || [];
        const idx = list.findIndex(function (item) { return item.key === updated.key; });
        if (idx >= 0) {
            list[idx] = Object.assign({}, list[idx], updated);
        }
        window.__RN_LIBRARY__ = library;
        renderAll();
    }

    function openEditorForTitle(titleObj) {
        RN.openMetaEditor(titleObj, applyUpdatedTitle);
    }

    /* Poster Card & Landscape Card ----------------------------------------- */
    function buildPosterCard(title) {
        const tp = RN.titleProgress(title, progressMap);
        const saved = RN.isSaved(title.key);

        let pct = 0;
        let isDone = false;
        if (tp.kind === "movie") {
            isDone = tp.state.status === "done";
            if (tp.state.status === "watching") pct = tp.state.percent;
        } else if (tp.total > 0) {
            isDone = tp.done === tp.total;
            if (tp.done > 0 || tp.started) {
                pct = Math.max(4, Math.round((tp.done / tp.total) * 100));
                if (tp.nextState && tp.nextState.status === "watching" && tp.done === 0) {
                    pct = Math.max(5, Math.round((tp.nextState.percent / tp.total)));
                }
            }
        }

        const badges = [];
        if (isDone) {
            badges.push(el("span", { class: "badge badge-done" }, [RN.icon("check"), "Đã xem"]));
        } else if (RN.isNew(title.modified_time)) {
            badges.push(el("span", { class: "badge badge-new", text: "Mới" }));
        } else if (title.kind === "series") {
            badges.push(el("span", { class: "badge", text: title.episode_count + " tập" }));
        } else if (title.resolution) {
            badges.push(el("span", { class: "badge", text: title.resolution }));
        }

        const frame = el("div", { class: "poster-frame" + (pct > 0 && !isDone ? " has-progress" : "") }, [
            RN.art(title.poster || title.backdrop, title.title, { alt: title.title }),
            badges.length ? el("div", { class: "poster-badges" }, badges) : null,
            el("span", { class: "play-orb" }, RN.icon("play")),
            pct > 0 && !isDone ? el("div", { class: "poster-progress" }, el("div", { class: "bar" }, el("i", { style: "width:" + pct + "%" }))) : null,
        ]);

        const metaParts = [];
        if (title.year) metaParts.push(el("span", { text: String(title.year) }));
        if (title.rating) metaParts.push(el("span", { class: "rating" }, [RN.icon("star"), String(title.rating)]));
        if (title.kind === "series") {
            metaParts.push(el("span", { text: tp.done > 0 ? tp.done + "/" + tp.total + " tập" : title.episode_count + " tập" }));
        } else if (title.duration) {
            metaParts.push(el("span", { text: RN.formatDuration(title.duration) }));
        } else if (title.ext) {
            metaParts.push(el("span", { text: title.ext }));
        }

        const saveBtn = el("button", {
            class: "poster-save" + (saved ? " is-on" : ""),
            type: "button",
            title: saved ? "Bỏ lưu" : "Lưu vào danh sách",
            "aria-label": saved ? "Bỏ lưu" : "Lưu vào danh sách",
            onclick: function (e) {
                e.preventDefault();
                e.stopPropagation();
                const nowSaved = RN.toggleSaved(title.key);
                RN.toast(nowSaved ? "Đã lưu: " + title.title : "Đã bỏ lưu: " + title.title);
                renderAll();
            },
        }, RN.icon(saved ? "bookmarkFill" : "bookmark"));

        const editBtn = el("button", {
            class: "poster-edit",
            type: "button",
            title: "Sửa bìa & mô tả",
            "aria-label": "Sửa bìa & mô tả: " + title.title,
            onclick: function (e) {
                e.preventDefault();
                e.stopPropagation();
                openEditorForTitle(title);
            },
        }, RN.icon("edit"));

        return el("article", { class: "poster-card" }, [
            el("a", { class: "poster-link", href: "/title/" + title.key }, [
                frame,
                el("div", { class: "poster-info" }, [
                    el("div", { class: "poster-title", text: title.title }),
                    metaParts.length ? el("div", { class: "poster-meta meta-line" }, metaParts) : null,
                ]),
            ]),
            editBtn,
            saveBtn,
        ]);
    }

    function buildCompactRow(title) {
        const tp = RN.titleProgress(title, progressMap);
        const saved = RN.isSaved(title.key);

        const meta = [];
        meta.push(el("span", { text: title.kind === "series" ? "Phim bộ (" + title.episode_count + " tập)" : "Phim lẻ" }));
        if (title.year) meta.push(el("span", { text: String(title.year) }));
        if (title.rating) meta.push(el("span", { class: "rating" }, [RN.icon("star"), String(title.rating)]));
        if (title.resolution) meta.push(el("span", { text: title.resolution }));
        const size = title.kind === "series" ? title.total_size : title.size;
        if (size) meta.push(el("span", { text: RN.formatBytes(size) }));
        if (tp.kind === "movie" && tp.state.status === "watching") {
            meta.push(el("span", { style: "color:var(--accent-2)", text: "Đang xem " + tp.state.percent + "%" }));
        } else if (tp.kind === "series" && tp.done > 0) {
            meta.push(el("span", { style: "color:var(--done)", text: "Đã xem " + tp.done + "/" + tp.total }));
        }

        const saveBtn = el("button", {
            class: "icon-btn" + (saved ? " is-on" : ""),
            type: "button",
            title: saved ? "Bỏ lưu" : "Lưu",
            onclick: function (e) {
                e.preventDefault();
                e.stopPropagation();
                RN.toggleSaved(title.key);
                renderAll();
            },
        }, RN.icon(saved ? "bookmarkFill" : "bookmark"));

        const rowEditBtn = el("button", {
            class: "icon-btn",
            type: "button",
            title: "Sửa bìa & mô tả",
            "aria-label": "Sửa bìa & mô tả: " + title.title,
            onclick: function (e) {
                e.preventDefault();
                e.stopPropagation();
                openEditorForTitle(title);
            },
        }, RN.icon("edit"));

        const action = RN.playAction(title, progressMap);
        return el("div", { class: "catalog-row" }, [
            el("a", { class: "catalog-row-link", href: "/title/" + title.key }, [
                el("div", { class: "catalog-row-thumb" }, RN.art(title.poster || title.backdrop, title.title)),
                el("div", { class: "catalog-row-main" }, [
                    el("div", { class: "catalog-row-title", text: title.title }),
                    el("div", { class: "catalog-row-meta meta-line" }, meta),
                ]),
            ]),
            el("div", { class: "catalog-row-aside" }, [
                el("a", { class: "btn btn-ghost btn-sm", href: action.href }, [RN.icon("play"), action.label]),
                rowEditBtn,
                saveBtn,
            ]),
        ]);
    }

    /* Continue Watching Rail ----------------------------------------------- */
    function renderContinueRail() {
        const items = [];
        allTitles().forEach(function (t) {
            if (t.kind === "movie") {
                const st = RN.progressState(progressMap, t.key);
                if (st.status === "watching") {
                    items.push({
                        href: "/watch/" + t.key,
                        videoKey: t.key,
                        title: t.title,
                        sub: st.duration > 0 ? RN.formatRemaining(st.position, st.duration) : "Từ " + RN.formatClock(st.position),
                        image: t.thumb_large || t.backdrop || t.poster,
                        percent: st.percent,
                        updated_at: st.updated_at,
                    });
                }
            } else {
                const eps = t.episodes || [];
                let bestEp = null;
                let bestState = null;
                eps.forEach(function (ep, idx) {
                    const st = RN.progressState(progressMap, ep.key);
                    if (st.status === "watching" && (!bestState || st.updated_at > bestState.updated_at)) {
                        bestEp = { ep: ep, idx: idx };
                        bestState = st;
                    }
                });
                if (bestEp && bestState) {
                    const epName = RN.episodeName(bestEp.ep);
                    items.push({
                        href: "/watch/" + bestEp.ep.key,
                        videoKey: bestEp.ep.key,
                        title: t.title,
                        sub: RN.episodeLabel(bestEp.ep, bestEp.idx) + (epName ? ": " + epName : "") + " — " + RN.formatClock(bestState.position),
                        image: bestEp.ep.thumb_large || bestEp.ep.thumb || t.backdrop || t.poster,
                        percent: bestState.percent,
                        updated_at: bestState.updated_at,
                    });
                }
            }
        });

        items.sort(function (a, b) { return (b.updated_at || 0) - (a.updated_at || 0); });
        clear(continueRail);

        if (!items.length) {
            continueSection.hidden = true;
            return;
        }
        continueSection.hidden = false;
        continueNote.textContent = items.length + " nội dung đang xem dở";

        items.slice(0, 14).forEach(function (it) {
            const card = el("article", { class: "wide-card" }, [
                el("a", { class: "wide-card-link", href: it.href }, [
                    el("div", { class: "wide-frame" }, [
                        RN.art(it.image, it.title, { landscape: true, alt: it.title }),
                        el("span", { class: "play-orb" }, RN.icon("play")),
                        el("div", { class: "wide-body" }, [
                            el("div", { class: "wide-title", text: it.title }),
                            el("div", { class: "wide-sub", text: it.sub }),
                            el("div", { class: "bar" }, el("i", { style: "width:" + it.percent + "%" })),
                        ]),
                    ]),
                ]),
                el("button", {
                    class: "card-remove",
                    type: "button",
                    title: "Ẩn khỏi Tiếp tục xem",
                    "aria-label": "Ẩn khỏi Tiếp tục xem",
                    onclick: async function (e) {
                        e.preventDefault();
                        e.stopPropagation();
                        delete progressMap[it.videoKey];
                        renderAll();
                        await RN.removeProgress(it.videoKey);
                        RN.toast("Đã ẩn khỏi Tiếp tục xem");
                    },
                }, RN.icon("x")),
            ]);
            continueRail.appendChild(card);
        });
        updateRailArrows("continue-rail");
    }

    function renderRecentRail() {
        const titles = allTitles().slice();
        if (titles.length < 3) {
            recentSection.hidden = true;
            return;
        }
        titles.sort(function (a, b) {
            return String(b.modified_time || "").localeCompare(String(a.modified_time || ""));
        });
        clear(recentRail);
        recentSection.hidden = false;
        titles.slice(0, 14).forEach(function (t) {
            recentRail.appendChild(buildPosterCard(t));
        });
        updateRailArrows("recent-rail");
    }

    function renderWatchlistRail() {
        const saved = RN.savedMap();
        const items = allTitles().filter(function (t) { return Boolean(saved[t.key]); });
        items.sort(function (a, b) { return (saved[b.key] || 0) - (saved[a.key] || 0); });
        clear(watchlistRail);
        if (!items.length) {
            watchlistSection.hidden = true;
            return;
        }
        watchlistSection.hidden = false;
        watchlistNote.textContent = items.length + " phim đã đánh dấu";
        items.forEach(function (t) {
            watchlistRail.appendChild(buildPosterCard(t));
        });
        updateRailArrows("watchlist-rail");
    }

    /* Catalog Grid/List, Filters & Genres ---------------------------------- */
    function renderGenreChips() {
        const counts = {};
        allTitles().forEach(function (t) {
            (t.genres || []).forEach(function (g) {
                counts[g] = (counts[g] || 0) + 1;
            });
        });
        const genres = Object.keys(counts).sort(function (a, b) {
            return counts[b] - counts[a] || RN.collator.compare(a, b);
        });

        clear(genreChips);
        if (!genres.length) {
            genreChips.hidden = true;
            return;
        }
        genreChips.hidden = false;

        genreChips.appendChild(el("button", {
            class: "chip-btn" + (!activeGenre ? " is-on" : ""),
            type: "button",
            text: "Mọi thể loại",
            onclick: function () {
                activeGenre = "";
                renderCatalog();
            },
        }));

        genres.forEach(function (g) {
            genreChips.appendChild(el("button", {
                class: "chip-btn" + (activeGenre === g ? " is-on" : ""),
                type: "button",
                text: g + " (" + counts[g] + ")",
                onclick: function () {
                    activeGenre = activeGenre === g ? "" : g;
                    renderCatalog();
                },
            }));
        });
    }

    function updateFilterCounts() {
        const titles = allTitles();
        let movies = 0;
        let series = 0;
        let watching = 0;
        let unwatched = 0;
        let saved = 0;

        titles.forEach(function (t) {
            if (t.kind === "movie") movies += 1;
            else series += 1;

            const tp = RN.titleProgress(t, progressMap);
            const isDone = tp.total > 0 && tp.done === tp.total;
            const isWatching =
                (tp.kind === "movie" && tp.state.status === "watching") ||
                (tp.kind === "series" && tp.started && !isDone);
            if (isWatching) watching += 1;
            if (!tp.started && !isDone) unwatched += 1;
            if (RN.isSaved(t.key)) saved += 1;
        });

        document.getElementById("f-all").textContent = String(titles.length);
        document.getElementById("f-movie").textContent = String(movies);
        document.getElementById("f-series").textContent = String(series);
        document.getElementById("f-watching").textContent = String(watching);
        document.getElementById("f-unwatched").textContent = String(unwatched);
        document.getElementById("f-saved").textContent = String(saved);
    }

    function sortCatalog(items) {
        const copy = items.slice();
        if (activeSort === "name") {
            copy.sort(function (a, b) { return RN.collator.compare(a.title, b.title); });
        } else if (activeSort === "rating") {
            copy.sort(function (a, b) {
                return (b.rating || 0) - (a.rating || 0) || RN.collator.compare(a.title, b.title);
            });
        } else if (activeSort === "size") {
            copy.sort(function (a, b) {
                const sa = Number(a.kind === "series" ? a.total_size : a.size || 0);
                const sb = Number(b.kind === "series" ? b.total_size : b.size || 0);
                return sb - sa || RN.collator.compare(a.title, b.title);
            });
        } else {
            copy.sort(function (a, b) {
                return String(b.modified_time || "").localeCompare(String(a.modified_time || "")) ||
                    RN.collator.compare(a.title, b.title);
            });
        }
        return copy;
    }

    function renderCatalog() {
        const titles = allTitles();
        if (!titles.length) {
            catalogSection.hidden = true;
            return;
        }
        catalogSection.hidden = false;
        highlightTopNav();
        updateFilterCounts();
        renderGenreChips();

        filterButtons.forEach(function (b) {
            b.classList.toggle("is-active", b.dataset.filter === activeFilter);
        });
        viewGridBtn.classList.toggle("is-active", viewMode === "grid");
        viewListBtn.classList.toggle("is-active", viewMode === "list");

        const filtered = sortCatalog(titles.filter(function (t) {
            if (activeFilter === "movie" && t.kind !== "movie") return false;
            if (activeFilter === "series" && t.kind !== "series") return false;
            if (activeFilter === "saved" && !RN.isSaved(t.key)) return false;

            const tp = RN.titleProgress(t, progressMap);
            const isDone = tp.total > 0 && tp.done === tp.total;
            const isWatching =
                (tp.kind === "movie" && tp.state.status === "watching") ||
                (tp.kind === "series" && tp.started && !isDone);
            if (activeFilter === "watching" && !isWatching) return false;
            if (activeFilter === "unwatched" && (tp.started || isDone)) return false;

            if (activeGenre && !(t.genres || []).includes(activeGenre)) return false;
            return true;
        }));

        const totalEps = titles.reduce(function (n, t) { return n + (t.episode_count || 0); }, 0);
        const mCount = titles.filter(function (t) { return t.kind === "movie"; }).length;
        const sCount = titles.filter(function (t) { return t.kind === "series"; }).length;
        catalogSummary.textContent =
            "Hiển thị " + filtered.length + " / " + titles.length + " tựa phim (" + mCount + " phim lẻ, " + sCount + " phim bộ, " + totalEps + " tập)";

        clear(catalogGrid);
        clear(catalogList);

        if (!filtered.length) {
            catalogGrid.hidden = true;
            catalogList.hidden = true;
            catalogEmpty.hidden = false;
            return;
        }
        catalogEmpty.hidden = true;

        if (viewMode === "list") {
            catalogGrid.hidden = true;
            catalogList.hidden = false;
            filtered.forEach(function (t) { catalogList.appendChild(buildCompactRow(t)); });
        } else {
            catalogList.hidden = true;
            catalogGrid.hidden = false;
            filtered.forEach(function (t) { catalogGrid.appendChild(buildPosterCard(t)); });
        }
    }

    function updateRailArrows(railId) {
        const rail = document.getElementById(railId);
        if (!rail) return;
        const prev = document.querySelector('[data-rail-prev="' + railId + '"]');
        const next = document.querySelector('[data-rail-next="' + railId + '"]');
        if (prev) prev.disabled = rail.scrollLeft <= 8;
        if (next) next.disabled = rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 8;
    }

    function wireRailArrows() {
        document.querySelectorAll("[data-rail-prev], [data-rail-next]").forEach(function (btn) {
            const isPrev = Boolean(btn.dataset.railPrev);
            const railId = btn.dataset.railPrev || btn.dataset.railNext;
            const rail = document.getElementById(railId);
            if (!rail) return;
            btn.addEventListener("click", function () {
                const delta = Math.max(280, Math.round(rail.clientWidth * 0.78));
                rail.scrollBy({ left: isPrev ? -delta : delta, behavior: "smooth" });
            });
        });
        document.querySelectorAll(".rail-track").forEach(function (rail) {
            rail.addEventListener("scroll", function () { updateRailArrows(rail.id); }, { passive: true });
        });
    }

    function renderAll() {
        const hasError = library.ok === false && library.error;
        errorWrap.hidden = !hasError;
        if (hasError) errorText.textContent = library.error;

        const isEmptyLibrary = !allTitles().length && !hasError;
        onboardSection.hidden = !isEmptyLibrary;

        try { renderHero(); } catch (_err) {}
        try { renderContinueRail(); } catch (_err) {}
        try { renderRecentRail(); } catch (_err) {}
        try { renderWatchlistRail(); } catch (_err) {}
        try { renderCatalog(); } catch (_err) {}
    }

    /* Events --------------------------------------------------------------- */
    sortSelect.value = activeSort;
    sortSelect.addEventListener("change", function () {
        activeSort = sortSelect.value;
        RN.store.set(RN.KEYS.sort, activeSort);
        renderCatalog();
    });

    filterButtons.forEach(function (btn) {
        btn.addEventListener("click", function () {
            activeFilter = btn.dataset.filter || "all";
            renderCatalog();
        });
    });

    viewGridBtn.addEventListener("click", function () {
        viewMode = "grid";
        RN.store.set(VIEW_MODE_KEY, viewMode);
        renderCatalog();
    });

    viewListBtn.addEventListener("click", function () {
        viewMode = "list";
        RN.store.set(VIEW_MODE_KEY, viewMode);
        renderCatalog();
    });

    resetCatalogBtn.addEventListener("click", function () {
        activeFilter = "all";
        activeGenre = "";
        renderCatalog();
    });

    heroShuffle.addEventListener("click", function () {
        const titles = allTitles();
        if (!titles.length) return;
        const pool = titles.filter(function (t) {
            const tp = RN.titleProgress(t, progressMap);
            return !(tp.total > 0 && tp.done === tp.total);
        });
        const list = pool.length ? pool : titles;
        const pick = list[Math.floor(Math.random() * list.length)];
        const action = RN.playAction(pick, progressMap);
        window.location.href = action.href;
    });

    async function doRefresh() {
        refreshBtn.disabled = true;
        refreshBtn.classList.add("is-spinning");
        try {
            const res = await fetch("/api/refresh", { method: "POST" });
            const data = await res.json();
            if (!res.ok) throw new Error((data && data.detail) || "Không thể làm mới thư viện");
            if (data.library) {
                library = Object.assign({ ok: true, error: null }, data.library);
                window.__RN_LIBRARY__ = library;
            }
            renderAll();
            if (data.throttled) {
                RN.toast("Thư viện vừa được cập nhật (thử lại sau " + data.retry_after + "s)");
            } else {
                RN.toast("Đã đồng bộ " + (library.titles || []).length + " tựa phim từ Google Drive");
            }
        } catch (err) {
            RN.toast(err.message || "Lỗi kết nối khi làm mới");
        } finally {
            refreshBtn.disabled = false;
            refreshBtn.classList.remove("is-spinning");
        }
    }

    refreshBtn.addEventListener("click", doRefresh);
    if (onboardRefresh) onboardRefresh.addEventListener("click", doRefresh);

    // Boot
    RN.initChrome({
        shortcuts: [
            ["Chọn ngẫu nhiên một phim", ["R"]],
        ],
    });
    wireRailArrows();
    progressMap = RN.localProgressMap(allVideoKeys());
    renderAll();

    RN.syncProgress(allVideoKeys(), progressMap).then(function (synced) {
        progressMap = synced;
        renderAll();
    });

    document.addEventListener("keydown", function (e) {
        const tag = (e.target && e.target.tagName) || "";
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || RN.hasOpenOverlay()) return;
        if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "r") {
            e.preventDefault();
            heroShuffle.click();
        }
    });
})();
