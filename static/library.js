(function () {
    "use strict";

    const RN = window.RN;
    if (!RN) return;
    const el = RN.el;
    const clear = RN.clear;
    const VIEW_MODE_KEY = "rn_catalog_view_mode";

    let library = { ok: true, error: null, titles: [], enrich_status: null };
    try {
        library = JSON.parse(document.getElementById("initial-library").textContent || "{}");
    } catch (_err) {}
    window.__RN_LIBRARY__ = library;

    let progressMap = {};
    let activeFilter = "all";
    let activeGenre = "";
    let inlineQuery = "";
    let activeSort = RN.store.get(RN.KEYS.sort, "recent");
    let viewMode = RN.store.get(VIEW_MODE_KEY, "grid");
    let heroCandidates = [];
    let heroIndex = 0;
    let currentHeroKey = "";
    let currentHeroBg = "";
    let currentHeroPoster = "";
    let heroSwapTimer = null;
    let heroCleanupTimer = null;
    let enrichPollTimer = null;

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
    const heroDetailLabel = document.getElementById("hero-detail-label");
    const heroSave = document.getElementById("hero-save");
    const heroSaveIcon = document.getElementById("hero-save-icon");
    const heroSaveLabel = document.getElementById("hero-save-label");
    const heroEdit = document.getElementById("hero-edit");
    const heroShuffle = document.getElementById("hero-shuffle");
    const heroSwitcher = document.getElementById("hero-switcher");
    const heroPoster = document.getElementById("hero-poster");

    const autoMetaBtn = document.getElementById("auto-meta-btn");
    const autoMetaIcon = document.getElementById("auto-meta-icon");
    const autoMetaBtnLabel = document.getElementById("auto-meta-btn-label");
    const autoSyncBanner = document.getElementById("auto-sync-banner");
    const autoSyncTitle = document.getElementById("auto-sync-title");
    const autoSyncSub = document.getElementById("auto-sync-sub");
    const autoSyncFill = document.getElementById("auto-sync-fill");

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
    const inlineSearch = document.getElementById("inline-search");
    const inlineSearchClear = document.getElementById("inline-search-clear");
    const filterButtons = Array.from(document.querySelectorAll(".segmented button[data-filter]"));
    const sortSelect = document.getElementById("sort-select");
    const viewGridBtn = document.getElementById("view-grid-btn");
    const viewListBtn = document.getElementById("view-list-btn");
    const genreChips = document.getElementById("genre-chips");
    const catalogGrid = document.getElementById("catalog-grid");
    const catalogList = document.getElementById("catalog-list");
    const catalogEmpty = document.getElementById("catalog-empty");
    const emptyHeading = document.getElementById("empty-heading");
    const emptyDesc = document.getElementById("empty-desc");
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

    /* Live Auto-Cover & Description Enrichment ----------------------------- */
    function updateEnrichStatusUi(st) {
        if (!st) return;
        library.enrich_status = st;
        const missingCount = Math.max(Number(st.missing_posters || 0), Number(st.missing_overviews || 0));

        if (st.running) {
            const total = Math.max(1, Number(st.total || 1));
            const done = Math.min(total, Number(st.done || 0));
            const pct = Math.max(6, Math.round((done / total) * 100));
            autoSyncBanner.hidden = false;
            autoSyncTitle.textContent = "Đang tự động tìm bìa & mô tả (" + done + "/" + total + ")";
            autoSyncSub.textContent = st.current
                ? "Đang tra cứu: " + st.current
                : "Đang đồng bộ thông tin cho kho phim...";
            autoSyncFill.style.width = pct + "%";

            autoMetaIcon.classList.add("is-spinning");
            autoMetaBtnLabel.textContent = "Đang tìm (" + done + "/" + total + ")";
        } else {
            autoSyncBanner.hidden = true;
            autoMetaIcon.classList.remove("is-spinning");
            if (missingCount > 0) {
                autoMetaBtnLabel.textContent = "Tự lấy bìa (" + missingCount + ")";
            } else {
                autoMetaBtnLabel.textContent = "Cập nhật bìa";
            }
        }
    }

    async function pullLatestLibraryQuietly() {
        try {
            const res = await fetch("/api/videos");
            if (!res.ok) return;
            const fresh = await res.json();
            library = Object.assign({ ok: true, error: null }, fresh);
            window.__RN_LIBRARY__ = library;
            renderAll();
        } catch (_err) {}
    }

    function startEnrichPolling() {
        if (enrichPollTimer) return;
        let lastDone = -1;
        enrichPollTimer = setInterval(async function () {
            try {
                const res = await fetch("/api/meta/status");
                if (!res.ok) return;
                const st = await res.json();
                updateEnrichStatusUi(st);

                if (st.running) {
                    if (st.done > 0 && st.done !== lastDone && st.done % 2 === 0) {
                        lastDone = st.done;
                        pullLatestLibraryQuietly();
                    }
                } else {
                    clearInterval(enrichPollTimer);
                    enrichPollTimer = null;
                    await pullLatestLibraryQuietly();
                    if (Number(st.updated || 0) > 0) {
                        RN.toast("Đã tự động cập nhật bìa & mô tả cho " + st.updated + " phim!");
                    }
                }
            } catch (_err) {
                clearInterval(enrichPollTimer);
                enrichPollTimer = null;
            }
        }, 1800);
    }

    async function triggerAutoFetch() {
        const st = library.enrich_status || {};
        if (st.running) {
            RN.toast("Hệ thống đang tự động tìm bìa & mô tả...");
            startEnrichPolling();
            return;
        }
        const missingCount = Math.max(Number(st.missing_posters || 0), Number(st.missing_overviews || 0));
        const mode = missingCount > 0 ? "missing" : "all";
        autoMetaBtn.disabled = true;
        try {
            const res = await fetch("/api/meta/auto-fetch", {
                method: "POST",
                headers: RN.adminHeaders({ "Content-Type": "application/json" }),
                body: JSON.stringify({ mode: mode }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error((data && data.detail) || "Không thể khởi chạy tự động tìm bìa");
            updateEnrichStatusUi(data.status);
            RN.toast(
                mode === "missing"
                    ? "Đang tự động tìm bìa & mô tả cho các phim còn thiếu..."
                    : "Đang quét cập nhật lại bìa & mô tả toàn bộ kho phim..."
            );
            startEnrichPolling();
        } catch (err) {
            RN.toast(err.message || "Lỗi khi chạy tự động tìm bìa");
        } finally {
            autoMetaBtn.disabled = false;
        }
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
                reason = "Đang xem dở — Bấm để xem tiếp";
            } else if (tp.kind === "series" && tp.started && tp.done < tp.total) {
                score = 950 + tp.updated_at;
                reason = "Phim bộ đang theo dõi";
            } else if (t.poster || t.backdrop) {
                score = 400 + (t.rating ? t.rating * 10 : 0) + (RN.isNew(t.modified_time) ? 40 : 0);
                reason = RN.isNew(t.modified_time) ? "Phim mới cập nhật" : "Gợi ý nổi bật hôm nay";
            } else {
                score = 100 + (RN.isNew(t.modified_time) ? 30 : 0);
                reason = RN.isNew(t.modified_time) ? "Mới thêm lên Drive" : " Gợi ý từ kho phim";
            }
            return { title: t, score: score.valueOf(), reason: reason.trim() };
        });

        scored.sort(function (a, b) {
            if (b.score !== a.score) return b.score - a.score;
            return String(b.title.modified_time || "").localeCompare(String(a.title.modified_time || ""));
        });
        return scored.slice(0, 6);
    }

    function renderHero() {
        const titles = allTitles();
        if (!titles.length) {
            heroSection.hidden = true;
            currentHeroKey = "";
            currentHeroBg = "";
            currentHeroPoster = "";
            return;
        }
        heroCandidates = pickHeroCandidates();
        if (heroIndex >= heroCandidates.length) heroIndex = 0;
        const pick = heroCandidates[heroIndex];
        const t = pick.title;
        const action = RN.playAction(t, progressMap);
        const tp = action.tp;
        const hue = RN.hues(t.title);
        const heroChanged = t.key !== currentHeroKey;
        const bgSrc = t.backdrop || t.poster || "";
        const posterSrc = t.poster || t.backdrop || "";
        const reduceMotion = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

        heroSection.hidden = false;
        const usingPosterFallback = !t.backdrop && Boolean(t.poster);
        heroSection.classList.toggle("is-poster-fallback", usingPosterFallback);
        heroSection.style.setProperty("--h1", hue.h1);
        heroSection.style.setProperty("--h2", hue.h2);

        if (bgSrc !== currentHeroBg || heroChanged) {
            if (heroCleanupTimer) {
                clearTimeout(heroCleanupTimer);
                heroCleanupTimer = null;
            }
            if (!bgSrc) {
                clear(heroMedia);
            } else {
                const bgImg = el("img", { class: "is-loading", src: bgSrc, alt: "", decoding: "async" });
                const revealBg = function () {
                    bgImg.classList.remove("is-loading");
                    bgImg.classList.add("is-loaded");
                    const prevImgs = Array.from(heroMedia.querySelectorAll("img")).filter(function (node) { return node !== bgImg; });
                    if (prevImgs.length) {
                        if (reduceMotion) {
                            prevImgs.forEach(function (node) { node.remove(); });
                        } else {
                            heroCleanupTimer = setTimeout(function () {
                                prevImgs.forEach(function (node) { node.remove(); });
                                heroCleanupTimer = null;
                            }, 420);
                        }
                    }
                };
                bgImg.addEventListener("load", revealBg, { once: true });
                bgImg.addEventListener("error", function () { bgImg.remove(); }, { once: true });
                heroMedia.appendChild(bgImg);
                if (bgImg.complete && bgImg.naturalWidth > 0) revealBg();
            }
        }

        if (posterSrc !== currentHeroPoster || heroChanged) {
            clear(heroPoster);
            heroPoster.appendChild(RN.art(posterSrc, t.title, { eager: true, alt: t.title }));
        }

        if (heroChanged) {
            const heroContent = heroSection.querySelector(".hero-content");
            if (heroContent && !reduceMotion && currentHeroKey) {
                if (heroSwapTimer) clearTimeout(heroSwapTimer);
                heroContent.classList.add("is-swapping");
                heroSwapTimer = setTimeout(function () {
                    requestAnimationFrame(function () {
                        heroContent.classList.remove("is-swapping");
                    });
                    heroSwapTimer = null;
                }, 40);
            }
        }

        currentHeroKey = t.key;
        currentHeroBg = bgSrc;
        currentHeroPoster = posterSrc;

        heroReason.hidden = !pick.reason;
        heroReason.textContent = pick.reason;
        heroTitle.textContent = t.title;
        heroAlt.hidden = !t.alt_title;
        heroAlt.textContent = t.alt_title || "";

        clear(heroMeta);
        buildMetaParts(t).forEach(function (node) { heroMeta.appendChild(node); });

        const desc = t.overview || t.tagline || "Bấm Chi tiết để xem danh sách tệp, hoặc bấm Sửa bìa để cập nhật tóm tắt phim.";
        heroOverview.hidden = false;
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
        if (heroDetailLabel) {
            heroDetailLabel.textContent = t.kind === "series" ? "Danh sách tập (" + t.episode_count + ")" : "Chi tiết phim";
        }

        const saved = RN.isSaved(t.key);
        heroSave.classList.toggle("is-on", saved);
        RN.setIcon(heroSaveIcon, saved ? "check" : "bookmark");
        heroSaveLabel.textContent = saved ? "Đã lưu" : "Yêu thích";
        heroSave.onclick = function () {
            const nowSaved = RN.toggleSaved(t.key);
            RN.toast(nowSaved ? "Đã lưu vào yêu thích: " + t.title : "Đã bỏ lưu: " + t.title);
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
            const len = heroCandidates.length;
            heroSwitcher.appendChild(el("button", {
                class: "hero-nav-btn",
                type: "button",
                title: "Đề xuất trước",
                "aria-label": "Đề xuất trước",
                onclick: function () {
                    heroIndex = (heroIndex - 1 + len) % len;
                    renderHero();
                },
            }, RN.icon("chevronLeft")));
            heroCandidates.forEach(function (cand, idx) {
                const dot = el("button", {
                    class: "hero-dot" + (idx === heroIndex ? " is-active" : ""),
                    type: "button",
                    title: cand.title.title,
                    "aria-label": "Xem đề xuất: " + cand.title.title,
                    onclick: function () {
                        heroIndex = idx;
                        renderHero();
                    },
                });
                heroSwitcher.appendChild(dot);
            });
            heroSwitcher.appendChild(el("button", {
                class: "hero-nav-btn",
                type: "button",
                title: "Đề xuất tiếp theo",
                "aria-label": "Đề xuất tiếp theo",
                onclick: function () {
                    heroIndex = (heroIndex + 1) % len;
                    renderHero();
                },
            }, RN.icon("chevronRight")));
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

    /* Poster Card & Story Card (with description!) ------------------------- */
    function buildPosterCard(title) {
        const action = RN.playAction(title, progressMap);
        const tp = action.tp;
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

        // 1-click direct Play button right on the poster orb!
        const directPlayOrb = el("a", {
            class: "poster-play-orb",
            href: action.href,
            title: action.label + ": " + title.title,
            "aria-label": action.label + ": " + title.title,
        }, RN.icon("play"));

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

        const saveBtn = el("button", {
            class: "poster-save" + (saved ? " is-on" : ""),
            type: "button",
            title: saved ? "Bỏ yêu thích" : "Lưu yêu thích",
            "aria-label": saved ? "Bỏ yêu thích" : "Lưu yêu thích",
            onclick: function (e) {
                e.preventDefault();
                e.stopPropagation();
                const nowSaved = RN.toggleSaved(title.key);
                RN.toast(nowSaved ? "Đã lưu: " + title.title : "Đã bỏ lưu: " + title.title);
                renderAll();
            },
        }, RN.icon(saved ? "bookmarkFill" : "bookmark"));

        const shortDesc = title.overview || ((title.genres && title.genres.length) ? title.genres.join(", ") : "");

        const media = el("div", { class: "poster-media" }, [
            el("a", { class: "poster-link", href: "/title/" + title.key }, frame),
            directPlayOrb,
            el("div", { class: "poster-quick-actions" }, [editBtn, saveBtn]),
        ]);

        const infoLink = el("a", { class: "poster-info-link", href: "/title/" + title.key },
            el("div", { class: "poster-info" }, [
                el("div", { class: "poster-title", text: title.title }),
                metaParts.length ? el("div", { class: "poster-meta meta-line" }, metaParts) : null,
                shortDesc ? el("p", { class: "poster-desc", text: shortDesc }) : null,
            ])
        );

        return el("article", { class: "poster-card" }, [media, infoLink]);
    }

    function buildStoryCard(title) {
        const action = RN.playAction(title, progressMap);
        const tp = action.tp;
        const saved = RN.isSaved(title.key);

        const meta = [];
        meta.push(el("span", { text: title.kind === "series" ? "Phim bộ (" + title.episode_count + " tập)" : "Phim lẻ" }));
        if (title.year) meta.push(el("span", { class: "meta-strong", text: String(title.year) }));
        if (title.rating) meta.push(el("span", { class: "rating" }, [RN.icon("star"), String(title.rating)]));
        if (title.resolution) meta.push(el("span", { class: "res-tag", text: title.resolution }));
        if (title.genres && title.genres.length) {
            meta.push(el("span", { text: title.genres.slice(0, 3).join(", ") }));
        }

        const hasOverview = Boolean(title.overview && title.overview.trim());
        const descNode = el("p", {
            class: "story-desc" + (hasOverview ? "" : " is-empty"),
            text: hasOverview ? title.overview : "Chưa có mô tả cho phim này. Bấm Sửa bìa để cập nhật nhanh.",
        });

        const editBtn = el("button", {
            class: "btn btn-ghost btn-sm",
            type: "button",
            onclick: function () { openEditorForTitle(title); },
        }, [RN.icon("edit"), "Sửa bìa"]);

        const saveBtn = el("button", {
            class: "icon-btn" + (saved ? " is-on" : ""),
            type: "button",
            title: saved ? "Bỏ lưu" : "Lưu yêu thích",
            onclick: function () {
                RN.toggleSaved(title.key);
                renderAll();
            },
        }, RN.icon(saved ? "bookmarkFill" : "bookmark"));

        return el("article", { class: "story-card" }, [
            el("a", { class: "story-poster", href: "/title/" + title.key }, [
                RN.art(title.poster || title.backdrop, title.title, { alt: title.title }),
            ]),
            el("div", { class: "story-body" }, [
                el("a", { class: "story-title-link", href: "/title/" + title.key, text: title.title }),
                el("div", { class: "story-meta meta-line" }, meta),
                descNode,
                el("div", { class: "story-actions" }, [
                    el("a", { class: "btn btn-primary btn-sm", href: action.href }, [RN.icon("play"), action.label]),
                    el("a", { class: "btn btn-ghost btn-sm", href: "/title/" + title.key }, [
                        title.kind === "series" ? "Chọn tập (" + tp.total + ")" : "Chi tiết",
                    ]),
                    editBtn,
                    saveBtn,
                ]),
            ]),
        ]);
    }

    /* Continue Watching, Recent & Watchlist Rails -------------------------- */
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
        continueNote.textContent = items.length + " phim bạn đang xem dở";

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
        RN.updateRailState("continue-rail");
    }

    function renderRecentRail() {
        // Hide redundant rails while user is actively filtering/searching in the catalog
        if (inlineQuery.trim() || activeFilter !== "all" || activeGenre) {
            recentSection.hidden = true;
            return;
        }
        const titles = allTitles().slice();
        if (titles.length < 4) {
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
        RN.updateRailState("recent-rail");
    }

    function renderWatchlistRail() {
        if (inlineQuery.trim() || activeFilter !== "all" || activeGenre) {
            watchlistSection.hidden = true;
            return;
        }
        const saved = RN.savedMap();
        const items = allTitles().filter(function (t) { return Boolean(saved[t.key]); });
        items.sort(function (a, b) { return (saved[b.key] || 0) - (saved[a.key] || 0); });
        clear(watchlistRail);
        if (!items.length) {
            watchlistSection.hidden = true;
            return;
        }
        watchlistSection.hidden = false;
        watchlistNote.textContent = items.length + " phim đã lưu";
        items.forEach(function (t) {
            watchlistRail.appendChild(buildPosterCard(t));
        });
        RN.updateRailState("watchlist-rail");
    }

    function syncHomeRailVisibility() {
        const filtering = Boolean(inlineQuery.trim() || activeFilter !== "all" || activeGenre);
        if (filtering) {
            recentSection.hidden = true;
            watchlistSection.hidden = true;
            return;
        }
        if (!recentRail.children.length) renderRecentRail();
        else {
            recentSection.hidden = allTitles().length < 4;
            if (!recentSection.hidden) RN.updateRailState("recent-rail");
        }
        if (!watchlistRail.children.length) renderWatchlistRail();
        else {
            const savedCount = allTitles().filter(function (t) { return Boolean(RN.savedMap()[t.key]); }).length;
            watchlistSection.hidden = savedCount === 0;
            if (!watchlistSection.hidden) RN.updateRailState("watchlist-rail");
        }
    }

    function renderFilterUpdate() {
        try { syncHomeRailVisibility(); } catch (_err) {}
        try { renderCatalog(); } catch (_err) {}
    }

    /* Catalog, Inline Search, Filters & Genres ----------------------------- */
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
            text: "Tất cả thể loại",
            onclick: function () {
                activeGenre = "";
                renderFilterUpdate();
            },
        }));

        genres.forEach(function (g) {
            genreChips.appendChild(el("button", {
                class: "chip-btn" + (activeGenre === g ? " is-on" : ""),
                type: "button",
                text: g + " (" + counts[g] + ")",
                onclick: function () {
                    activeGenre = activeGenre === g ? "" : g;
                    renderFilterUpdate();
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

    function matchesInlineQuery(title, normQ) {
        if (!normQ) return true;
        const terms = normQ.split(/\s+/).filter(Boolean);
        const epText = (title.episodes || []).map(function (ep) { return ep.title + " " + ep.name; }).join(" ");
        const haystack = RN.normalize([
            title.title,
            title.alt_title,
            title.name,
            title.year,
            (title.genres || []).join(" "),
            title.overview,
            epText,
        ].join(" "));
        return terms.every(function (term) { return haystack.indexOf(term) !== -1; });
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

        const normQ = RN.normalize(inlineQuery.trim());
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
            if (!matchesInlineQuery(t, normQ)) return false;
            return true;
        }));

        const totalEps = titles.reduce(function (n, t) { return n + (t.episode_count || 0); }, 0);
        const mCount = titles.filter(function (t) { return t.kind === "movie"; }).length;
        const sCount = titles.filter(function (t) { return t.kind === "series"; }).length;
        catalogSummary.textContent =
            "Đang hiển thị " + filtered.length + " / " + titles.length + " phim (" + mCount + " phim lẻ, " + sCount + " phim bộ, " + totalEps + " tập)";

        clear(catalogGrid);
        clear(catalogList);

        if (!filtered.length) {
            catalogGrid.hidden = true;
            catalogList.hidden = true;
            catalogEmpty.hidden = false;
            if (normQ) {
                emptyHeading.textContent = "Không có phim nào khớp với \u201c" + inlineQuery.trim() + "\u201d";
                emptyDesc.textContent = "Thử tìm bằng tên tiếng Anh, tên không dấu hoặc xóa bớt bộ lọc.";
            } else {
                emptyHeading.textContent = "Chưa có phim nào trong mục này";
                emptyDesc.textContent = "Thử chuyển sang mục Tất cả hoặc chọn thể loại khác.";
            }
            return;
        }
        catalogEmpty.hidden = true;

        if (viewMode === "list") {
            catalogGrid.hidden = true;
            catalogList.hidden = false;
            filtered.forEach(function (t) { catalogList.appendChild(buildStoryCard(t)); });
        } else {
            catalogList.hidden = true;
            catalogGrid.hidden = false;
            filtered.forEach(function (t) { catalogGrid.appendChild(buildPosterCard(t)); });
        }
    }

    function renderAll() {
        const hasError = library.ok === false && library.error;
        errorWrap.hidden = !hasError;
        if (hasError) errorText.textContent = library.error;

        const isEmptyLibrary = !allTitles().length && !hasError;
        onboardSection.hidden = !isEmptyLibrary;

        if (library.enrich_status) {
            updateEnrichStatusUi(library.enrich_status);
        }

        try { renderHero(); } catch (_err) {}
        try { renderContinueRail(); } catch (_err) {}
        try { renderRecentRail(); } catch (_err) {}
        try { renderWatchlistRail(); } catch (_err) {}
        try { renderCatalog(); } catch (_err) {}
    }

    /* Events --------------------------------------------------------------- */
    const debouncedFilter = RN.debounce(renderFilterUpdate, 120);
    inlineSearch.addEventListener("input", function () {
        inlineQuery = inlineSearch.value;
        inlineSearchClear.hidden = !inlineQuery.length;
        debouncedFilter();
    });

    inlineSearchClear.addEventListener("click", function () {
        inlineSearch.value = "";
        inlineQuery = "";
        inlineSearchClear.hidden = true;
        renderFilterUpdate();
        inlineSearch.focus();
    });

    document.querySelectorAll(".topnav-links a[data-nav]").forEach(function (link) {
        link.addEventListener("click", function (e) {
            e.preventDefault();
            const target = link.dataset.nav || "all";
            activeFilter = target;
            activeGenre = "";
            renderFilterUpdate();
            const nextUrl = target === "all" ? "/" : target === "saved" ? "/?saved=1" : "/?kind=" + target;
            window.history.replaceState(null, "", nextUrl);
            if (target !== "all" && catalogSection && !catalogSection.hidden) {
                catalogSection.scrollIntoView({ behavior: "smooth", block: "start" });
            } else {
                window.scrollTo({ top: 0, behavior: "smooth" });
            }
        });
    });

    sortSelect.value = activeSort;
    sortSelect.addEventListener("change", function () {
        activeSort = sortSelect.value;
        RN.store.set(RN.KEYS.sort, activeSort);
        renderCatalog();
    });

    filterButtons.forEach(function (btn) {
        btn.addEventListener("click", function () {
            activeFilter = btn.dataset.filter || "all";
            renderFilterUpdate();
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
        inlineQuery = "";
        inlineSearch.value = "";
        inlineSearchClear.hidden = true;
        renderFilterUpdate();
    });

    autoMetaBtn.addEventListener("click", triggerAutoFetch);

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
            if (library.enrich_status && library.enrich_status.running) {
                startEnrichPolling();
            }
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
    RN.wireRails(document);
    progressMap = RN.localProgressMap(allVideoKeys());
    renderAll();

    if (library.enrich_status && library.enrich_status.running) {
        startEnrichPolling();
    } else {
        fetch("/api/meta/status")
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (st) {
                if (st) {
                    updateEnrichStatusUi(st);
                    if (st.running) startEnrichPolling();
                }
            })
            .catch(function () {});
    }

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
