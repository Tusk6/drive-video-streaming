(function () {
    "use strict";

    const RN = window.RN;
    const el = RN.el;
    const clear = RN.clear;

    const ctx = JSON.parse(document.getElementById("title-context").textContent || "{}");
    const title = ctx.title || {};
    const related = ctx.related || [];
    const episodes = title.episodes || [];

    let progressMap = {};
    let activeSeason = "";

    const titleHero = document.getElementById("title-hero");
    const heroMedia = document.getElementById("hero-media");
    const titlePoster = document.getElementById("title-poster");
    const crumbKind = document.getElementById("crumb-kind");
    const crumbTitle = document.getElementById("crumb-title");
    const titleName = document.getElementById("title-name");
    const titleAlt = document.getElementById("title-alt");
    const titleMeta = document.getElementById("title-meta");
    const titleGenres = document.getElementById("title-genres");
    const titleTagline = document.getElementById("title-tagline");
    const titleOverview = document.getElementById("title-overview");
    const titleProgress = document.getElementById("title-progress");
    const titleProgressBar = document.getElementById("title-progress-bar");
    const titleProgressText = document.getElementById("title-progress-text");
    const primaryPlay = document.getElementById("primary-play");
    const primaryPlayLabel = document.getElementById("primary-play-label");
    const saveBtn = document.getElementById("save-btn");
    const saveIcon = document.getElementById("save-icon");
    const saveLabel = document.getElementById("save-label");
    const editMetaBtn = document.getElementById("edit-meta-btn");
    const resetProgressBtn = document.getElementById("reset-progress-btn");
    const markWatchedBtn = document.getElementById("mark-watched-btn");

    const episodesSection = document.getElementById("episodes-section");
    const episodesSummary = document.getElementById("episodes-summary");
    const seasonTabs = document.getElementById("season-tabs");
    const epFilter = document.getElementById("ep-filter");
    const episodeList = document.getElementById("episode-list");
    const specGrid = document.getElementById("spec-grid");
    const relatedSection = document.getElementById("related-section");
    const relatedRail = document.getElementById("related-rail");

    function renderHero() {
        const hue = RN.hues(title.title);
        const posterFallback = !title.backdrop && Boolean(title.poster);
        titleHero.classList.toggle("is-poster-fallback", posterFallback);
        titleHero.style.setProperty("--h1", hue.h1);
        titleHero.style.setProperty("--h2", hue.h2);

        clear(heroMedia);
        const bgSrc = title.backdrop || title.poster;
        if (bgSrc) {
            const bgImg = el("img", { src: bgSrc, alt: "" });
            bgImg.addEventListener("error", function () { bgImg.remove(); }, { once: true });
            heroMedia.appendChild(bgImg);
        }

        clear(titlePoster);
        titlePoster.appendChild(RN.art(title.poster || title.backdrop, title.title, { eager: true, alt: title.title }));

        crumbKind.textContent = title.kind === "series" ? "Phim bộ" : "Phim lẻ";
        crumbKind.href = title.kind === "series" ? "/?kind=series" : "/?kind=movie";
        crumbTitle.textContent = title.title;

        titleName.textContent = title.title;
        titleAlt.hidden = !title.alt_title;
        titleAlt.textContent = title.alt_title || "";

        clear(titleMeta);
        if (title.rating) titleMeta.appendChild(el("span", { class: "rating" }, [RN.icon("star"), String(title.rating)]));
        if (title.year) titleMeta.appendChild(el("span", { class: "meta-strong", text: String(title.year) }));
        if (title.kind === "series") {
            const sText = title.seasons && title.seasons.length > 1 ? title.seasons.length + " phần, " : "";
            titleMeta.appendChild(el("span", { text: sText + title.episode_count + " tập" }));
        } else if (title.duration) {
            titleMeta.appendChild(el("span", { text: RN.formatDuration(title.duration) }));
        }
        if (title.resolution) titleMeta.appendChild(el("span", { class: "res-tag", text: title.resolution }));

        clear(titleGenres);
        if (title.genres && title.genres.length) {
            titleGenres.hidden = false;
            title.genres.forEach(function (g) {
                titleGenres.appendChild(el("a", {
                    class: "genre-pill",
                    href: "/?genre=" + encodeURIComponent(g),
                    text: g,
                }));
            });
        }

        titleTagline.hidden = !title.tagline;
        titleTagline.textContent = title.tagline || "";
        titleOverview.hidden = !title.overview;
        titleOverview.textContent = title.overview || "";
    }

    function renderActionsAndProgress() {
        const action = RN.playAction(title, progressMap);
        const tp = action.tp;

        primaryPlay.href = action.href;
        primaryPlayLabel.textContent = action.label + (action.detail ? " " + action.detail.trim() : "");

        const isDone = tp.total > 0 && tp.done === tp.total;
        if (tp.kind === "movie" && tp.state.status === "watching") {
            titleProgress.hidden = false;
            titleProgress.querySelector(".bar").classList.remove("is-done");
            titleProgressBar.style.width = tp.state.percent + "%";
            titleProgressText.textContent =
                tp.state.duration > 0 ? RN.formatRemaining(tp.state.position, tp.state.duration) : "Đang xem từ " + RN.formatClock(tp.state.position);
        } else if (tp.kind === "series" && (tp.started || tp.done > 0)) {
            titleProgress.hidden = false;
            titleProgress.querySelector(".bar").classList.toggle("is-done", isDone);
            const pct = Math.max(4, Math.round((tp.done / tp.total) * 100));
            titleProgressBar.style.width = pct + "%";
            titleProgressText.textContent = isDone ? "Đã xem hết bộ (" + tp.total + " tập)" : "Đã xem " + tp.done + "/" + tp.total + " tập";
        } else if (isDone) {
            titleProgress.hidden = false;
            titleProgress.querySelector(".bar").classList.add("is-done");
            titleProgressBar.style.width = "100%";
            titleProgressText.textContent = "Đã xem xong";
        } else {
            titleProgress.hidden = true;
        }

        const saved = RN.isSaved(title.key);
        saveBtn.classList.toggle("is-on", saved);
        RN.setIcon(saveIcon, saved ? "check" : "bookmark");
        saveLabel.textContent = saved ? "Đã lưu" : "Lưu vào danh sách";

        resetProgressBtn.hidden = !(tp.started || tp.done > 0);
        markWatchedBtn.hidden = isDone || !RN.titleVideoKeys(title).length;
    }

    function renderSeasonTabs() {
        const seasons = title.seasons || [];
        clear(seasonTabs);
        if (seasons.length <= 1) {
            seasonTabs.hidden = true;
            return;
        }
        seasonTabs.hidden = false;
        seasonTabs.appendChild(el("button", {
            class: "chip-btn" + (!activeSeason ? " is-on" : ""),
            type: "button",
            text: "Tất cả (" + episodes.length + ")",
            onclick: function () {
                activeSeason = "";
                renderEpisodes();
            },
        }));
        seasons.forEach(function (s) {
            seasonTabs.appendChild(el("button", {
                class: "chip-btn" + (activeSeason === s ? " is-on" : ""),
                type: "button",
                text: s,
                onclick: function () {
                    activeSeason = s;
                    renderEpisodes();
                },
            }));
        });
    }

    function renderEpisodes() {
        if (title.kind !== "series" || !episodes.length) {
            episodesSection.hidden = true;
            return;
        }
        episodesSection.hidden = false;
        renderSeasonTabs();

        const tp = RN.titleProgress(title, progressMap);
        const nextKey = tp.next ? tp.next.key : "";
        const q = RN.normalize(epFilter.value.trim());

        const visible = episodes.filter(function (ep, idx) {
            if (activeSeason && ep.season !== activeSeason) return false;
            if (!q) return true;
            const hay = RN.normalize([RN.episodeLabel(ep, idx), ep.title, ep.name, ep.season].join(" "));
            return hay.indexOf(q) !== -1;
        });

        episodesSummary.textContent = visible.length + " / " + episodes.length + " tập";
        clear(episodeList);

        visible.forEach(function (ep) {
            const origIndex = episodes.indexOf(ep);
            const st = RN.progressState(progressMap, ep.key);
            const epLabel = RN.episodeLabel(ep, origIndex);
            const epSubTitle = RN.episodeName(ep);

            const meta = [];
            if (ep.season) meta.push(el("span", { text: ep.season }));
            if (ep.resolution) meta.push(el("span", { text: ep.resolution }));
            if (ep.size) meta.push(el("span", { text: RN.formatBytes(ep.size) }));
            if (ep.subtitles && ep.subtitles.length) meta.push(el("span", { text: "Có phụ đề" }));

            let stateEl;
            if (st.status === "done") {
                stateEl = el("span", { class: "ep-state is-done" }, [RN.icon("check"), "Đã xem"]);
            } else if (st.status === "watching") {
                stateEl = el("span", { class: "ep-state is-watching", text: "Tiếp tục " + RN.formatClock(st.position) });
            } else {
                stateEl = el("span", { class: "ep-state", text: ep.duration ? RN.formatDuration(ep.duration) : "Chưa xem" });
            }

            const pct = st.status === "done" ? 100 : st.percent;
            const row = el("li", null, el("a", {
                class: "episode-row" + (ep.key === nextKey ? " is-next" : ""),
                href: "/watch/" + ep.key,
            }, [
                el("div", { class: "ep-num", text: String(ep.ep_number || origIndex + 1).padStart(2, "0") }),
                el("div", { class: "ep-thumb" }, [
                    RN.art(ep.thumb || title.backdrop || title.poster, epLabel, { landscape: true, alt: epLabel }),
                    el("span", { class: "play-orb" }, RN.icon("play")),
                    ep.duration ? el("span", { class: "ep-duration", text: RN.formatClock(ep.duration) }) : null,
                    pct > 0 ? el("div", { class: "bar" + (st.status === "done" ? " is-done" : "") }, el("i", { style: "width:" + pct + "%" })) : null,
                ]),
                el("div", { class: "ep-body" }, [
                    el("div", { class: "ep-title" }, [
                        epLabel,
                        epSubTitle ? el("span", { text: " — " + epSubTitle }) : null,
                    ]),
                    meta.length ? el("div", { class: "meta-line" }, meta) : null,
                ]),
                stateEl,
            ]));
            episodeList.appendChild(row);
        });
    }

    function renderSpecs() {
        clear(specGrid);
        const rows = [];
        rows.push(["Tên tệp / thư mục gốc", title.name || "—"]);
        rows.push(["Loại", title.kind === "series" ? "Phim bộ (" + title.episode_count + " tập)" : "Phim lẻ"]);
        if (title.ext) rows.push(["Định dạng", title.ext]);
        if (title.resolution) rows.push(["Độ phân giải", title.resolution]);
        const size = title.kind === "series" ? title.total_size : title.size;
        if (size) rows.push(["Dung lượng", RN.formatBytes(size)]);
        if (title.duration) rows.push(["Thời lượng", RN.formatDuration(title.duration)]);
        if (title.modified_time) rows.push(["Cập nhật trên Drive", RN.formatDate(title.modified_time)]);
        if (title.kind === "movie") {
            const subs = title.subtitles || [];
            rows.push(["Phụ đề đi kèm", subs.length ? subs.map(function (s) { return s.label; }).join(", ") : "Chưa có (có thể nạp rời)"]);
        }

        rows.forEach(function (pair) {
            specGrid.appendChild(el("div", null, [
                el("dt", { text: pair[0] }),
                el("dd", { text: pair[1] }),
            ]));
        });
    }

    function renderRelated() {
        clear(relatedRail);
        if (!related.length) {
            relatedSection.hidden = true;
            return;
        }
        relatedSection.hidden = false;
        related.forEach(function (item) {
            const card = el("article", { class: "poster-card" }, el("a", { class: "poster-link", href: "/title/" + item.key }, [
                el("div", { class: "poster-frame" }, [
                    RN.art(item.poster || item.backdrop, item.title, { alt: item.title }),
                    el("span", { class: "play-orb" }, RN.icon("play")),
                ]),
                el("div", { class: "poster-info" }, [
                    el("div", { class: "poster-title", text: item.title }),
                    item.year ? el("div", { class: "poster-meta", text: String(item.year) }) : null,
                ]),
            ]));
            relatedRail.appendChild(card);
        });
    }

    function renderDynamic() {
        renderActionsAndProgress();
        renderEpisodes();
    }

    saveBtn.addEventListener("click", function () {
        const nowSaved = RN.toggleSaved(title.key);
        RN.toast(nowSaved ? "Đã lưu: " + title.title : "Đã bỏ lưu: " + title.title);
        renderActionsAndProgress();
    });

    if (editMetaBtn) {
        editMetaBtn.addEventListener("click", function () {
            RN.openMetaEditor(title, function (updated) {
                Object.assign(title, updated);
                document.title = title.title + " | " + (document.title.split(" | ")[1] || "Rạp Nhà");
                renderHero();
                renderSpecs();
                renderDynamic();
            });
        });
    }

    resetProgressBtn.addEventListener("click", async function () {
        const keys = RN.titleVideoKeys(title);
        keys.forEach(function (k) { delete progressMap[k]; });
        renderDynamic();
        await Promise.all(keys.map(function (k) { return RN.removeProgress(k); }));
        RN.toast("Đã đặt lại tiến độ xem");
    });

    markWatchedBtn.addEventListener("click", async function () {
        const keys = RN.titleVideoKeys(title);
        const nowSec = Math.floor(Date.now() / 1000);
        const vidId = RN.viewerId();
        await Promise.all(keys.map(async function (k) {
            const ep = episodes.find(function (e) { return e.key === k; }) || title;
            const dur = Number(ep.duration || 600);
            progressMap[k] = RN.writeLocalProgress(k, {
                position: 0,
                duration: dur,
                completed: true,
                updated_at: nowSec,
            });
            try {
                await fetch("/api/progress/" + encodeURIComponent(k), {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ viewer_id: vidId, position: 0, duration: dur, completed: true }),
                });
            } catch (_err) {}
        }));
        renderDynamic();
        RN.toast("Đã đánh dấu hoàn thành");
    });

    epFilter.addEventListener("input", renderEpisodes);

    document.querySelectorAll("[data-rail-prev], [data-rail-next]").forEach(function (btn) {
        const isPrev = Boolean(btn.dataset.railPrev);
        const rail = document.getElementById(btn.dataset.railPrev || btn.dataset.railNext);
        if (!rail) return;
        btn.addEventListener("click", function () {
            const delta = Math.max(280, Math.round(rail.clientWidth * 0.78));
            rail.scrollBy({ left: isPrev ? -delta : delta, behavior: "smooth" });
        });
    });

    RN.initChrome();
    renderHero();
    renderSpecs();
    renderRelated();

    const keys = RN.titleVideoKeys(title);
    progressMap = RN.localProgressMap(keys);
    renderDynamic();

    RN.syncProgress(keys, progressMap).then(function (synced) {
        progressMap = synced;
        renderDynamic();
    });
})();
