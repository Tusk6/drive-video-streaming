/* Shared UI toolkit for every page: storage, progress sync, icons, art,
   command palette, settings, shortcuts and toasts. Exposed as window.RN. */
(function () {
    "use strict";

    const KEYS = {
        viewer: "drive_stream_viewer_id",
        watchlist: "drive_stream_watchlist",
        progressPrefix: "drive_stream_progress_v2_",
        legacyPrefix: "drive_stream_position_",
        theater: "drive_stream_theater_mode",
        speed: "drive_stream_playback_speed",
        autonext: "drive_stream_autonext",
        autoskip: "rn_autoskip_intro",
        introPrefix: "rn_intro_",
        volume: "rn_volume",
        sort: "rn_catalog_sort",
        adminToken: "rn_admin_token",
    };

    /* Storage ------------------------------------------------------------ */
    const store = {
        get(key, fallback) {
            try {
                const value = localStorage.getItem(key);
                return value === null ? fallback : value;
            } catch (_err) {
                return fallback;
            }
        },
        set(key, value) {
            try {
                localStorage.setItem(key, value);
            } catch (_err) {}
        },
        remove(key) {
            try {
                localStorage.removeItem(key);
            } catch (_err) {}
        },
        json(key, fallback) {
            try {
                const raw = localStorage.getItem(key);
                if (raw === null) return fallback;
                const parsed = JSON.parse(raw);
                return parsed === null || parsed === undefined ? fallback : parsed;
            } catch (_err) {
                return fallback;
            }
        },
        setJson(key, value) {
            store.set(key, JSON.stringify(value));
        },
    };

    function makeId() {
        if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
        return String(Date.now()) + "_" + Math.random().toString(36).slice(2);
    }

    function viewerId() {
        let id = store.get(KEYS.viewer, "");
        if (!id) {
            id = makeId();
            store.set(KEYS.viewer, id);
        }
        return id;
    }

    function setViewerId(id) {
        store.set(KEYS.viewer, String(id).trim().slice(0, 128));
    }

    /* Formatting --------------------------------------------------------- */
    const collator = new Intl.Collator("vi", { numeric: true, sensitivity: "base" });

    function normalize(value) {
        return String(value || "")
            .toLocaleLowerCase("vi-VN")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/đ/g, "d");
    }

    function formatBytes(bytes) {
        let value = Number(bytes || 0);
        if (!value || value <= 0) return "";
        const units = ["B", "KB", "MB", "GB", "TB"];
        let idx = 0;
        while (value >= 1024 && idx < units.length - 1) {
            value /= 1024;
            idx += 1;
        }
        const digits = value >= 100 || idx <= 1 ? 0 : 1;
        return value.toLocaleString("vi-VN", { maximumFractionDigits: digits }) + " " + units[idx];
    }

    function formatClock(seconds) {
        const total = Math.max(0, Math.floor(Number(seconds || 0)));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        return (h > 0 ? h + ":" : "") + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
    }

    function formatDuration(seconds) {
        const mins = Math.round(Number(seconds || 0) / 60);
        if (!mins) return "";
        if (mins < 60) return mins + " phút";
        const h = Math.floor(mins / 60);
        const r = mins % 60;
        return h + " giờ" + (r ? " " + r + " phút" : "");
    }

    function formatRemaining(position, duration) {
        if (!duration || duration <= position) return "";
        return "Còn " + formatDuration(Math.max(60, duration - position));
    }

    function formatDate(iso) {
        if (!iso) return "";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return "";
        return d.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
    }

    function daysSince(iso) {
        const t = new Date(iso || 0).getTime();
        if (!t) return Infinity;
        return (Date.now() - t) / 86400000;
    }

    function isNew(iso) {
        return daysSince(iso) <= 7;
    }

    /* DOM ---------------------------------------------------------------- */
    function el(tag, props, children) {
        const node = document.createElement(tag);
        if (props) {
            Object.keys(props).forEach(function (key) {
                const value = props[key];
                if (value === null || value === undefined || value === false) return;
                if (key === "class") node.className = value;
                else if (key === "text") node.textContent = value;
                else if (key === "style") node.setAttribute("style", value);
                else if (key === "dataset") Object.assign(node.dataset, value);
                else if (key.slice(0, 2) === "on" && typeof value === "function") {
                    node.addEventListener(key.slice(2), value);
                } else if (value === true) node.setAttribute(key, "");
                else node.setAttribute(key, String(value));
            });
        }
        appendChildren(node, children);
        return node;
    }

    function appendChildren(node, children) {
        if (children === null || children === undefined) return;
        (Array.isArray(children) ? children : [children]).forEach(function (child) {
            if (child === null || child === undefined || child === false) return;
            node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
        });
    }

    function clear(node) {
        while (node && node.firstChild) node.removeChild(node.firstChild);
    }

    /* Icons -------------------------------------------------------------- */
    const ICONS = {
        play: { fill: true, d: ["M7 4.8v14.4a1 1 0 0 0 1.53.85l11.5-7.2a1 1 0 0 0 0-1.7L8.53 3.95A1 1 0 0 0 7 4.8z"] },
        plus: { d: ["M12 5v14", "M5 12h14"] },
        check: { d: ["M20 6 9 17l-5-5"] },
        bookmark: { d: ["M6 3.5h12a1 1 0 0 1 1 1V21l-7-4.5L5 21V4.5a1 1 0 0 1 1-1z"] },
        bookmarkFill: { fill: true, d: ["M6 3.5h12a1 1 0 0 1 1 1V21l-7-4.5L5 21V4.5a1 1 0 0 1 1-1z"] },
        search: { d: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "m20 20-4-4"] },
        x: { d: ["M18 6 6 18", "M6 6l12 12"] },
        chevronLeft: { d: ["m15 18-6-6 6-6"] },
        chevronRight: { d: ["m9 18 6-6-6-6"] },
        arrowLeft: { d: ["M19 12H5", "m12 19-7-7 7-7"] },
        settings: { d: ["M3 7h11", "M18 7h3", "M16 5v4", "M3 17h4", "M11 17h10", "M9 15v4"] },
        refresh: { d: ["M21 12a9 9 0 1 1-2.64-6.36", "M21 3v6h-6"] },
        restart: { d: ["M3 12a9 9 0 1 0 2.64-6.36", "M3 3v6h6"] },
        shuffle: { d: ["M16 3h5v5", "M4 20 21 3", "M21 16v5h-5", "M15 15l6 6", "M4 4l5 5"] },
        info: { d: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 16v-5", "M12 8h.01"] },
        star: { fill: true, d: ["M12 2.6l2.85 5.95 6.55.8-4.84 4.53 1.28 6.48L12 17.2l-5.84 3.16 1.28-6.48L2.6 9.35l6.55-.8z"] },
        skip: { d: ["M5 5v14l9-7z", "M19 5v14"] },
        prev: { d: ["M19 5v14l-9-7z", "M5 5v14"] },
        pip: { d: ["M3 6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z", "M13 12h5v4h-5z"] },
        theater: { d: ["M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z"] },
        download: { d: ["M12 4v11", "m7 10 5 5 5-5", "M5 20h14"] },
        external: { d: ["M14 4h6v6", "M20 4l-9 9", "M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"] },
        keyboard: { d: ["M3 7a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z", "M7 10h.01", "M11 10h.01", "M15 10h.01", "M8 14h8"] },
        captions: { d: ["M3 7a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z", "M10.5 10.2a2.2 2.2 0 1 0 0 3.6", "M17 10.2a2.2 2.2 0 1 0 0 3.6"] },
        flag: { d: ["M5 21V4", "M5 4h12l-2.5 4L17 12H5"] },
        link: { d: ["M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1", "M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"] },
        copy: { d: ["M9 9h11v11H9z", "M5 15H4V4h11v1"] },
        trash: { d: ["M4 7h16", "M10 11v6", "M14 11v6", "M6 7l1 13h10l1-13", "M9 7V4h6v3"] },
        list: { d: ["M9 6h12", "M9 12h12", "M9 18h12", "M4 6h.01", "M4 12h.01", "M4 18h.01"] },
        grid: { d: ["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"] },
        moon: { d: ["M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"] },
        clock: { d: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 7v5l3 2"] },
        share: { d: ["M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7", "M16 6l-4-4-4 4", "M12 2v13"] },
        edit: { d: ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"] },
        image: { d: ["M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z", "M8.5 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z", "m20 15-5-5L5 21"] },
        sparkles: { d: ["M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z", "M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z", "M5 16l.7 1.6L7.3 18.3l-1.6.7L5 20.6l-.7-1.6-1.6-.7 1.6-.7L5 16z"] },
        enter: { d: ["M20 5v7a3 3 0 0 1-3 3H5", "m9 11-4 4 4 4"] },
        updown: { d: ["m7 9 5-5 5 5", "m7 15 5 5 5-5"] },
    };

    function icon(name) {
        const def = ICONS[name] || ICONS.info;
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");
        svg.setAttribute("fill", def.fill ? "currentColor" : "none");
        if (!def.fill) {
            svg.setAttribute("stroke", "currentColor");
            svg.setAttribute("stroke-width", "1.9");
            svg.setAttribute("stroke-linecap", "round");
            svg.setAttribute("stroke-linejoin", "round");
        }
        def.d.forEach(function (d) {
            const path = document.createElementNS(ns, "path");
            path.setAttribute("d", d);
            svg.appendChild(path);
        });
        const wrap = document.createElement("i");
        wrap.className = "i";
        wrap.appendChild(svg);
        return wrap;
    }

    function hydrateIcons(root) {
        (root || document).querySelectorAll("[data-icon]").forEach(function (node) {
            if (node.dataset.iconDone) return;
            node.dataset.iconDone = "1";
            const svg = icon(node.dataset.icon).firstChild;
            node.classList.add("i");
            node.appendChild(svg);
        });
    }

    function setIcon(node, name) {
        if (!node) return;
        clear(node);
        node.appendChild(icon(name).firstChild);
    }

    /* Art ---------------------------------------------------------------- */
    function hashString(value) {
        let h = 2166136261;
        const s = String(value || "");
        for (let i = 0; i < s.length; i += 1) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return h >>> 0;
    }

    function hues(seed) {
        const h = hashString(seed);
        const h1 = h % 360;
        const h2 = (h1 + 30 + ((h >>> 9) % 90)) % 360;
        return { h1: h1, h2: h2 };
    }

    function placeholder(title, opts) {
        const options = opts || {};
        const hue = hues(title);
        return el("div", {
            class: "art-fallback" + (options.landscape ? " is-landscape" : ""),
            style: "--h1:" + hue.h1 + ";--h2:" + hue.h2,
            "aria-hidden": "true",
        }, [
            el("span", { class: "art-fallback-title", text: title || "" }),
            options.sub ? el("span", { class: "art-fallback-sub", text: options.sub }) : null,
        ]);
    }

    function debounce(fn, wait) {
        let timer = null;
        return function () {
            const ctx = this;
            const args = arguments;
            if (timer) clearTimeout(timer);
            timer = setTimeout(function () {
                timer = null;
                fn.apply(ctx, args);
            }, wait);
        };
    }

    function art(src, title, opts) {
        const options = opts || {};
        if (!src) return placeholder(title, options);
        const img = el("img", {
            class: "art-img is-loading",
            src: src,
            alt: options.alt || "",
            loading: options.eager ? "eager" : "lazy",
            decoding: "async",
        });
        function markLoaded() {
            img.classList.remove("is-loading");
            img.classList.add("is-loaded");
        }
        img.addEventListener("load", markLoaded, { once: true });
        img.addEventListener("error", function () {
            if (img.parentNode) img.replaceWith(placeholder(title, options));
        }, { once: true });
        if (img.complete && img.naturalWidth > 0) markLoaded();
        return img;
    }

    /* Progress ------------------------------------------------------------ */
    function readLocalProgress(key) {
        const v2 = store.json(KEYS.progressPrefix + key, null);
        if (v2 && typeof v2 === "object") {
            return {
                position: Number(v2.position || 0),
                duration: Number(v2.duration || 0),
                updated_at: Number(v2.updated_at || 0),
                completed: Boolean(v2.completed),
            };
        }
        const legacy = parseFloat(store.get(KEYS.legacyPrefix + key, "0"));
        if (Number.isFinite(legacy) && legacy > 0) {
            return { position: legacy, duration: 0, updated_at: 1, completed: false };
        }
        return null;
    }

    function writeLocalProgress(key, record) {
        const clean = {
            position: Number(record.position || 0),
            duration: Number(record.duration || 0),
            completed: Boolean(record.completed),
            updated_at: Number(record.updated_at || Math.floor(Date.now() / 1000)),
        };
        store.setJson(KEYS.progressPrefix + key, clean);
        store.remove(KEYS.legacyPrefix + key);
        return clean;
    }

    function localProgressMap(keys) {
        const map = {};
        (keys || []).forEach(function (key) {
            const local = readLocalProgress(key);
            if (local) map[key] = local;
        });
        return map;
    }

    async function syncProgress(keys, baseMap) {
        const map = Object.assign({}, baseMap || localProgressMap(keys));
        try {
            const res = await fetch("/api/progress?viewer_id=" + encodeURIComponent(viewerId()));
            if (!res.ok) return map;
            const data = await res.json();
            const items = (data && data.items) || {};
            Object.keys(items).forEach(function (key) {
                const srv = items[key];
                const cur = map[key];
                if (!cur || Number(srv.updated_at || 0) >= Number(cur.updated_at || 0)) {
                    map[key] = {
                        position: Number(srv.position || 0),
                        duration: Number(srv.duration || 0),
                        updated_at: Number(srv.updated_at || 0),
                        completed: Boolean(srv.completed),
                    };
                }
            });
        } catch (_err) {}
        return map;
    }

    async function removeProgress(key) {
        store.remove(KEYS.progressPrefix + key);
        store.remove(KEYS.legacyPrefix + key);
        try {
            await fetch(
                "/api/progress/" + encodeURIComponent(key) + "?viewer_id=" + encodeURIComponent(viewerId()),
                { method: "DELETE" }
            );
        } catch (_err) {}
    }

    function progressState(map, key) {
        const p = map && map[key];
        if (!p) return { status: "new", percent: 0, position: 0, duration: 0, updated_at: 0 };
        if (p.completed === true || (p.completed === undefined && p.duration > 0 && p.position === 0 && p.updated_at > 1)) {
            return { status: "done", percent: 100, position: 0, duration: p.duration, updated_at: p.updated_at };
        }
        if (p.position > 5) {
            const pct = p.duration > 0 ? Math.min(98, Math.max(3, Math.round((p.position / p.duration) * 100))) : 20;
            return { status: "watching", percent: pct, position: p.position, duration: p.duration, updated_at: p.updated_at || 1 };
        }
        return { status: "new", percent: 0, position: 0, duration: p.duration || 0, updated_at: p.updated_at || 0 };
    }

    function titleVideoKeys(title) {
        if (title.kind === "series") return (title.episodes || []).map(function (ep) { return ep.key; });
        return [title.key];
    }

    /* Summarise viewing state for a movie or a series. */
    function titleProgress(title, map) {
        if (title.kind !== "series") {
            const st = progressState(map, title.key);
            return {
                kind: "movie",
                state: st,
                done: st.status === "done" ? 1 : 0,
                total: 1,
                next: title,
                nextIndex: 0,
                nextState: st,
                started: st.updated_at > 0,
                updated_at: st.updated_at,
            };
        }
        const episodes = title.episodes || [];
        let resume = null;
        let resumeIdx = -1;
        let resumeTime = -1;
        let lastDoneIdx = -1;
        let lastDoneTime = -1;
        let done = 0;
        let updated = 0;
        episodes.forEach(function (ep, i) {
            const st = progressState(map, ep.key);
            if (st.status === "done") {
                done += 1;
                if (st.updated_at >= lastDoneTime) {
                    lastDoneTime = st.updated_at;
                    lastDoneIdx = i;
                }
            }
            if (st.status === "watching" && st.updated_at > resumeTime) {
                resumeTime = st.updated_at;
                resume = ep;
                resumeIdx = i;
            }
            updated = Math.max(updated, st.updated_at || 0);
        });
        let nextIdx = 0;
        if (resume && resumeTime >= lastDoneTime) nextIdx = resumeIdx;
        else if (lastDoneIdx >= 0 && lastDoneIdx < episodes.length - 1) nextIdx = lastDoneIdx + 1;
        else if (resume) nextIdx = resumeIdx;
        const next = episodes[nextIdx] || null;
        return {
            kind: "series",
            done: done,
            total: episodes.length,
            next: next,
            nextIndex: nextIdx,
            nextState: next ? progressState(map, next.key) : null,
            started: updated > 0,
            updated_at: updated,
        };
    }

    function episodeLabel(ep, index) {
        const n = ep && ep.ep_number ? ep.ep_number : (index || 0) + 1;
        return "Tập " + n;
    }

    function episodeName(ep) {
        const title = String((ep && ep.title) || "").trim();
        const folded = normalize(title).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
        if (!folded) return "";
        if (/^(tap|ep|episode|e|phan)?\s*\d+$/.test(folded)) return "";
        return title;
    }

    function playAction(title, map) {
        const tp = titleProgress(title, map);
        if (tp.kind === "movie") {
            if (tp.state.status === "watching") {
                return { href: "/watch/" + title.key, label: "Xem tiếp", detail: "từ " + formatClock(tp.state.position), tp: tp };
            }
            if (tp.state.status === "done") return { href: "/watch/" + title.key, label: "Xem lại", detail: "", tp: tp };
            return { href: "/watch/" + title.key, label: "Phát phim", detail: "", tp: tp };
        }
        if (!tp.next) return { href: "/title/" + title.key, label: "Xem chi tiết", detail: "", tp: tp };
        const label = episodeLabel(tp.next, tp.nextIndex);
        const season = tp.next.season ? tp.next.season + ", " : "";
        if (tp.nextState && tp.nextState.status === "watching") {
            return { href: "/watch/" + tp.next.key, label: "Xem tiếp " + label, detail: season, tp: tp };
        }
        return { href: "/watch/" + tp.next.key, label: (tp.started ? "Phát " : "Bắt đầu ") + label, detail: season, tp: tp };
    }

    /* Watchlist ------------------------------------------------------------ */
    function isSaved(key) {
        return Boolean(store.json(KEYS.watchlist, {})[key]);
    }

    function toggleSaved(key) {
        const map = store.json(KEYS.watchlist, {});
        if (map[key]) delete map[key];
        else map[key] = Date.now();
        store.setJson(KEYS.watchlist, map);
        return Boolean(map[key]);
    }

    function savedMap() {
        return store.json(KEYS.watchlist, {});
    }

    /* Toast ---------------------------------------------------------------- */
    let toastTimer = null;
    let toastHideTimer = null;
    function toast(message) {
        let node = document.getElementById("rn-toast");
        if (!node) {
            node = el("div", { id: "rn-toast", class: "toast", role: "status", "aria-live": "polite" });
            document.body.appendChild(node);
        }
        if (toastTimer) clearTimeout(toastTimer);
        if (toastHideTimer) clearTimeout(toastHideTimer);
        node.textContent = message;
        node.hidden = false;
        node.classList.remove("is-visible");
        void node.offsetWidth;
        requestAnimationFrame(function () {
            node.classList.add("is-visible");
        });
        toastTimer = setTimeout(function () {
            node.classList.remove("is-visible");
            toastHideTimer = setTimeout(function () {
                node.hidden = true;
            }, 240);
        }, 2600);
    }

    async function copyText(text) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (_err) {
            const ta = el("textarea", { style: "position:fixed;opacity:0" });
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            let ok = false;
            try {
                ok = document.execCommand("copy");
            } catch (_e) {}
            ta.remove();
            return ok;
        }
    }

    /* Overlays ------------------------------------------------------------- */
    const overlayStack = [];

    function openOverlay(node, onClose) {
        document.body.appendChild(node);
        const entry = { node: node, onClose: onClose, lastFocus: document.activeElement };
        overlayStack.push(entry);
        document.documentElement.classList.add("has-overlay");
        node.addEventListener("mousedown", function (e) {
            if (e.target === node) closeOverlay(node);
        });
        return entry;
    }

    function closeOverlay(node) {
        const idx = overlayStack.findIndex(function (e) { return e.node === node; });
        if (idx === -1) return;
        const entry = overlayStack.splice(idx, 1)[0];
        entry.node.remove();
        if (overlayStack.length === 0) {
            document.documentElement.classList.remove("has-overlay");
        }
        if (entry.onClose) entry.onClose();
        if (entry.lastFocus && entry.lastFocus.focus) entry.lastFocus.focus();
    }

    function closeTopOverlay() {
        const top = overlayStack[overlayStack.length - 1];
        if (top) {
            closeOverlay(top.node);
            return true;
        }
        return false;
    }

    function dialog(titleText, bodyChildren, extraClass) {
        const closeBtn = el("button", { class: "icon-btn", type: "button", "aria-label": "Đóng" }, icon("x"));
        const overlay = el("div", { class: "overlay is-center" }, el("div", {
            class: "dialog" + (extraClass ? " " + extraClass : ""), role: "dialog", "aria-modal": "true", "aria-label": titleText,
        }, [
            el("div", { class: "dialog-head" }, [el("h2", { class: "dialog-title", text: titleText }), closeBtn]),
            el("div", { class: "dialog-body" }, bodyChildren),
        ]));
        closeBtn.addEventListener("click", function () { closeOverlay(overlay); });
        openOverlay(overlay);
        closeBtn.focus();
        return overlay;
    }

    function adminHeaders(extra) {
        const headers = Object.assign({}, extra || {});
        const tok = store.get(KEYS.adminToken, "").trim();
        if (tok) headers["X-Cache-Admin-Token"] = tok;
        return headers;
    }

    /* Shortcuts ------------------------------------------------------------ */
    const DEFAULT_SHORTCUTS = [
        ["Tìm phim, tập", ["Ctrl K", "/"]],
        ["Mở bảng phím tắt", ["?"]],
        ["Đóng hộp thoại", ["Esc"]],
    ];
    let pageShortcuts = [];

    function openShortcuts() {
        const rows = DEFAULT_SHORTCUTS.concat(pageShortcuts).map(function (row) {
            return el("li", null, [
                el("span", { text: row[0] }),
                el("span", null, row[1].map(function (k) { return el("kbd", { text: k }); })),
            ]);
        });
        dialog("Phím tắt", el("ul", { class: "shortcut-list" }, rows));
    }

    /* Settings -------------------------------------------------------------- */
    function switchRow(label, hint, key, defaultOn) {
        const on = store.get(key, defaultOn ? "1" : "0") !== "0";
        const btn = el("button", { class: "switch", type: "button", role: "switch", "aria-checked": on ? "true" : "false", "aria-label": label });
        btn.addEventListener("click", function () {
            const next = btn.getAttribute("aria-checked") !== "true";
            btn.setAttribute("aria-checked", next ? "true" : "false");
            store.set(key, next ? "1" : "0");
            document.dispatchEvent(new CustomEvent("rn:settings"));
        });
        return el("div", { class: "toggle-row" }, [el("div", null, [label, el("small", { text: hint })]), btn]);
    }

    function openSettings() {
        const storageBox = el("div", { class: "storage-meter" }, [
            el("div", { class: "storage-row" }, [
                el("span", { text: "Đang kiểm tra dung lượng ổ đĩa..." }),
            ]),
        ]);
        const adminWrap = el("div", { hidden: true });
        const adminInput = el("input", {
            class: "field",
            type: "password",
            value: store.get(KEYS.adminToken, ""),
            placeholder: "Nhập CACHE_ADMIN_TOKEN (nếu máy chủ bật khóa)",
            "aria-label": "Mã quản trị",
        });
        const saveAdminBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Lưu mã" });
        saveAdminBtn.addEventListener("click", function () {
            store.set(KEYS.adminToken, adminInput.value.trim());
            toast("Đã lưu mã quản trị trên trình duyệt này");
        });
        adminWrap.appendChild(el("div", { class: "field-row" }, [adminInput, saveAdminBtn]));

        const purgeCacheBtn = el("button", { class: "btn btn-primary btn-sm", type: "button" }, [
            icon("trash"),
            "Dọn bộ nhớ đệm video & ảnh tạm",
        ]);

        const oauthStatusPill = el("div", { class: "oauth-status-pill", text: "Đang kiểm tra trạng thái OAuth..." });
        const oauthClientId = el("input", {
            class: "field",
            placeholder: "Google OAuth Client ID",
            autocomplete: "off",
            "aria-label": "Google OAuth Client ID",
        });
        const oauthClientSecret = el("input", {
            class: "field",
            type: "password",
            placeholder: "Google OAuth Client Secret",
            autocomplete: "off",
            "aria-label": "Google OAuth Client Secret",
        });
        const oauthRefreshToken = el("input", {
            class: "field",
            type: "password",
            placeholder: "Google OAuth Refresh Token",
            autocomplete: "off",
            "aria-label": "Google OAuth Refresh Token",
        });
        const oauthSaveBtn = el("button", { class: "btn btn-primary btn-sm", type: "button", text: "Lưu & kiểm tra" });
        const oauthClearBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Gỡ cấu hình" });

        function renderOauthStatus(configured, source) {
            if (configured) {
                oauthStatusPill.classList.add("is-connected");
                oauthStatusPill.textContent =
                    "Đã kết nối OAuth Google Drive" + (source === "env" ? " (từ biến môi trường)" : " (từ Cài đặt)");
            } else {
                oauthStatusPill.classList.remove("is-connected");
                oauthStatusPill.textContent = "Chưa gắn OAuth — tự động lưu dự phòng trên máy chủ";
            }
        }

        function renderStorageInfo(st) {
            clear(storageBox);
            if (!st) {
                storageBox.appendChild(el("p", { text: "Không đọc được thông tin ổ đĩa." }));
                return;
            }
            const total = Number(st.disk_total_mb || 0);
            const used = Number(st.disk_used_mb || 0);
            const free = Number(st.disk_free_mb || 0);
            const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;

            storageBox.appendChild(el("div", { class: "storage-row" }, [
                el("strong", { text: total > 0 ? "Đã dùng " + used + " MB / " + total + " MB" : "Bộ nhớ đệm" }),
                el("span", { text: total > 0 ? "Còn trống " + free + " MB" : "" }),
            ]));
            if (total > 0) {
                storageBox.appendChild(el("div", { class: "bar" + (pct > 85 ? " is-warn" : ""), style: "margin:8px 0" }, [
                    el("i", { style: "width:" + pct + "%" }),
                ]));
            }
            const volMb = (
                Number(st.custom_covers_mb || 0) +
                Number(st.custom_subs_mb || 0) +
                Number(st.db_mb || 0)
            ).toFixed(2);
            storageBox.appendChild(el("div", { class: "storage-breakdown meta-line" }, [
                el("span", { text: (st.cache_separated ? "Đệm video (ổ tạm): " : "Đệm video: ") + st.video_cache_mb + " / " + st.video_limit_mb + " MB (" + st.cached_chunks + " mảnh)" }),
                el("span", { text: "Ảnh tạm: " + st.image_cache_mb + " MB" }),
                el("span", { text: "Phụ đề máy chủ: " + Number(st.custom_subs_count || 0) + " tệp (" + Number(st.custom_subs_mb || 0) + " MB)" }),
                el("span", { text: "Bìa tùy chỉnh, phụ đề & CSDL (Volume): " + volMb + " MB" }),
            ]));
            adminWrap.hidden = !st.admin_required;
            renderOauthStatus(Boolean(st.oauth_configured), st.oauth_source || "");
        }

        oauthSaveBtn.addEventListener("click", async function () {
            if (adminInput.value.trim()) store.set(KEYS.adminToken, adminInput.value.trim());
            oauthSaveBtn.disabled = true;
            try {
                const res = await fetch("/api/settings/drive-oauth", {
                    method: "POST",
                    headers: adminHeaders({ "Content-Type": "application/json" }),
                    body: JSON.stringify({
                        client_id: oauthClientId.value.trim(),
                        client_secret: oauthClientSecret.value.trim(),
                        refresh_token: oauthRefreshToken.value.trim(),
                    }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error((data && data.detail) || "Không lưu được OAuth 2.0");
                renderOauthStatus(Boolean(data.oauth_configured), "db");
                oauthClientSecret.value = "";
                oauthRefreshToken.value = "";
                toast("Đã xác thực và lưu OAuth 2.0 Google Drive!");
            } catch (err) {
                toast(err.message || "Lỗi xác thực OAuth 2.0");
            } finally {
                oauthSaveBtn.disabled = false;
            }
        });

        oauthClearBtn.addEventListener("click", async function () {
            if (adminInput.value.trim()) store.set(KEYS.adminToken, adminInput.value.trim());
            oauthClearBtn.disabled = true;
            try {
                const res = await fetch("/api/settings/drive-oauth", {
                    method: "POST",
                    headers: adminHeaders({ "Content-Type": "application/json" }),
                    body: JSON.stringify({ client_id: "", client_secret: "", refresh_token: "" }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error((data && data.detail) || "Không gỡ được OAuth 2.0");
                renderOauthStatus(Boolean(data.oauth_configured), "");
                oauthClientId.value = "";
                oauthClientSecret.value = "";
                oauthRefreshToken.value = "";
                toast("Đã gỡ cấu hình OAuth lưu trong Cài đặt");
            } catch (err) {
                toast(err.message || "Lỗi khi gỡ cấu hình OAuth");
            } finally {
                oauthClearBtn.disabled = false;
            }
        });

        fetch("/api/storage")
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(renderStorageInfo)
            .catch(function () { renderStorageInfo(null); });

        purgeCacheBtn.addEventListener("click", async function () {
            purgeCacheBtn.disabled = true;
            try {
                if (adminInput.value.trim()) store.set(KEYS.adminToken, adminInput.value.trim());
                const res = await fetch("/api/cache/clear", { method: "POST", headers: adminHeaders() });
                const data = await res.json();
                if (!res.ok) throw new Error((data && data.detail) || "Không thể dọn bộ nhớ đệm");
                renderStorageInfo(data.storage);
                toast("Đã giải phóng bộ nhớ đệm (giữ nguyên lịch sử & bìa phim)");
            } catch (err) {
                toast(err.message || "Lỗi khi dọn bộ nhớ đệm");
            } finally {
                purgeCacheBtn.disabled = false;
            }
        });

        const tmdbInput = el("input", {
            class: "field",
            placeholder: "Dán TMDB API Key (tùy chọn, tự lấy bìa tiếng Việt)",
            "aria-label": "TMDB API Key",
        });
        const tmdbBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Lưu TMDB" });
        tmdbBtn.addEventListener("click", async function () {
            if (adminInput.value.trim()) store.set(KEYS.adminToken, adminInput.value.trim());
            try {
                const res = await fetch("/api/settings/tmdb", {
                    method: "POST",
                    headers: adminHeaders({ "Content-Type": "application/json" }),
                    body: JSON.stringify({ api_key: tmdbInput.value.trim() }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error((data && data.detail) || "Không lưu được TMDB key");
                toast(data.tmdb_enabled ? "Đã bật tự động lấy bìa TMDB!" : "Đã xóa TMDB key");
            } catch (err) {
                toast(err.message || "Lỗi lưu TMDB key");
            }
        });

        const codeField = el("input", { class: "field", readonly: true, value: viewerId(), "aria-label": "Mã đồng bộ của thiết bị này" });
        const copyBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button" }, [icon("copy"), "Sao chép"]);
        copyBtn.addEventListener("click", async function () {
            if (await copyText(viewerId())) toast("Đã sao chép mã đồng bộ");
        });
        const pasteField = el("input", { class: "field", placeholder: "Dán mã từ thiết bị khác", "aria-label": "Mã đồng bộ từ thiết bị khác" });
        const applyBtn = el("button", { class: "btn btn-primary btn-sm", type: "button", text: "Dùng mã này" });
        applyBtn.addEventListener("click", function () {
            const value = pasteField.value.trim();
            if (value.length < 8) {
                toast("Mã đồng bộ cần ít nhất 8 ký tự");
                return;
            }
            setViewerId(value);
            toast("Đã liên kết. Đang tải lại lịch sử xem...");
            setTimeout(function () { window.location.reload(); }, 700);
        });
        const clearBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button" }, [icon("trash"), "Xóa lịch sử trên trình duyệt này"]);
        clearBtn.addEventListener("click", function () {
            const toRemove = [];
            try {
                for (let i = 0; i < localStorage.length; i += 1) {
                    const k = localStorage.key(i);
                    if (k && (k.indexOf(KEYS.progressPrefix) === 0 || k.indexOf(KEYS.legacyPrefix) === 0)) toRemove.push(k);
                }
            } catch (_err) {}
            toRemove.forEach(store.remove);
            toast("Đã xóa " + toRemove.length + " mục lịch sử cục bộ");
        });

        dialog("Cài đặt & Lưu trữ", [
            el("section", { class: "dialog-section" }, [
                el("h3", { text: "Dung lượng ổ đĩa máy chủ (Railway Volume)" }),
                el("p", { text: "Tự động giới hạn bộ nhớ đệm dưới 500 MB và luôn chừa vùng trống an toàn. Dọn đệm chỉ xóa mảnh video tạm, giữ nguyên lịch sử xem và bìa phim." }),
                storageBox,
                adminWrap,
                el("div", { class: "field-row" }, [purgeCacheBtn]),
            ]),
            el("section", { class: "dialog-section" }, [
                el("h3", { text: "Lưu phụ đề lên Google Drive cá nhân (OAuth 2.0)" }),
                el("p", { text: "Google Drive cá nhân (My Drive) không cho phép Service Account tải tệp mới do giới hạn 0 GB. Gắn OAuth 2.0 của bạn để lưu thẳng phụ đề lên Drive; nếu chưa gắn, hệ thống vẫn tự động lưu dự phòng trên máy chủ cho mọi người xem." }),
                oauthStatusPill,
                el("div", { class: "field-row" }, [oauthClientId]),
                el("div", { class: "field-row" }, [oauthClientSecret, oauthRefreshToken]),
                el("div", { class: "field-row" }, [oauthSaveBtn, oauthClearBtn]),
            ]),
            el("section", { class: "dialog-section" }, [
                el("h3", { text: "Nguồn bìa phim & mô tả tự động" }),
                el("p", { text: "Bạn có thể sửa bìa từng phim trực tiếp (tìm tự động không cần key), hoặc dán TMDB API Key tại đây để tự động tải bìa và tóm tắt tiếng Việt cho cả kho phim." }),
                el("div", { class: "field-row" }, [tmdbInput, tmdbBtn]),
            ]),
            el("section", { class: "dialog-section" }, [
                el("h3", { text: "Đồng bộ giữa các thiết bị" }),
                el("p", { text: "Dán cùng một mã trên điện thoại, máy tính bảng hay TV để xem tiếp liền mạch." }),
                el("div", { class: "field-row" }, [codeField, copyBtn]),
                el("div", { class: "field-row" }, [pasteField, applyBtn]),
            ]),
            el("section", { class: "dialog-section" }, [
                el("h3", { text: "Phát lại" }),
                switchRow("Tự chuyển sang tập tiếp theo", "Đếm ngược 8 giây khi hết tập", KEYS.autonext, true),
                switchRow("Tự bỏ qua đoạn mở đầu", "Chỉ áp dụng cho phim đã đặt mốc intro", KEYS.autoskip, false),
                el("div", { class: "field-row" }, clearBtn),
            ]),
        ]);
    }

    /* Cover & Description Editor ------------------------------------------- */
    function compressImageFile(file, maxW, maxH, quality) {
        return new Promise(function (resolve, reject) {
            const reader = new FileReader();
            reader.onerror = function () { reject(new Error("Không đọc được tệp ảnh")); };
            reader.onload = function () {
                const img = new Image();
                img.onerror = function () { reject(new Error("Định dạng ảnh không hỗ trợ")); };
                img.onload = function () {
                    let w = img.naturalWidth || img.width;
                    let h = img.naturalHeight || img.height;
                    const scale = Math.min(1, maxW / Math.max(1, w), maxH / Math.max(1, h));
                    w = Math.max(1, Math.round(w * scale));
                    h = Math.max(1, Math.round(h * scale));
                    const canvas = document.createElement("canvas");
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext("2d");
                    ctx.drawImage(img, 0, 0, w, h);
                    let dataUrl = canvas.toDataURL("image/webp", quality);
                    if (!dataUrl || dataUrl.indexOf("data:image/webp") !== 0) {
                        dataUrl = canvas.toDataURL("image/jpeg", quality);
                    }
                    const approxBytes = Math.round(((dataUrl.length - dataUrl.indexOf(",") - 1) * 3) / 4);
                    resolve({ dataUrl: dataUrl, bytes: approxBytes, width: w, height: h });
                };
                img.src = reader.result;
            };
            reader.readAsDataURL(file);
        });
    }

    const QUICK_GENRES = ["Hành động", "Tình cảm", "Hoạt hình", "Hài", "Kinh dị", "Tâm lý", "Viễn tưởng", "Hình sự", "Cổ trang", "Gia đình"];

    function openMetaEditor(titleObj, onSaved) {
        if (!titleObj || !titleObj.key) return;

        let posterData = "";
        let backdropData = "";
        let clearPoster = false;
        let clearBackdrop = false;

        // 1. Quick Auto-Search Bar
        const searchField = el("input", {
            class: "field",
            type: "search",
            value: titleObj.title || "",
            placeholder: "Nhập tên phim tiếng Anh hoặc tiếng Việt để tìm bìa...",
        });
        const searchBtn = el("button", { class: "btn btn-primary btn-sm", type: "button" }, [
            icon("search"),
            "Tìm gợi ý tự động",
        ]);
        const searchResultsBox = el("div", { class: "meta-search-results", hidden: true });

        // 2. Poster Preview & Upload/Paste/URL
        const previewFrame = el("div", { class: "meta-poster-preview" });
        const posterNote = el("div", { class: "meta-poster-note", text: "Kéo thả ảnh, dán Ctrl+V hoặc chọn tệp (tự nén ~50 KB)" });
        const posterFileInput = el("input", { type: "file", accept: "image/*", hidden: true });
        const pickPosterBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button" }, [icon("image"), "Chọn ảnh bìa"]);
        const removePosterBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Xóa bìa" });

        const posterUrlInput = el("input", {
            class: "field",
            value: titleObj.custom_poster_url || "",
            placeholder: "Hoặc dán link ảnh bìa https://... (0 KB ổ đĩa)",
        });

        const backdropFileInput = el("input", { type: "file", accept: "image/*", hidden: true });
        const pickBackdropBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Ảnh nền 16:9" });
        const backdropUrlInput = el("input", {
            class: "field",
            value: titleObj.custom_backdrop_url || "",
            placeholder: "Link ảnh nền ngang https://... (tùy chọn)",
        });

        // 3. Text Metadata Fields
        const titleInput = el("input", { class: "field", value: titleObj.title || "", placeholder: "Tên phim hiển thị" });
        const altInput = el("input", { class: "field", value: titleObj.alt_title || "", placeholder: "Tên gốc / tên tiếng Anh (tùy chọn)" });
        const yearInput = el("input", { class: "field", type: "number", min: "1900", max: "2100", value: titleObj.year || "", placeholder: "Năm (VD: 2024)" });
        const ratingInput = el("input", { class: "field", type: "number", step: "0.1", min: "0", max: "10", value: titleObj.rating || "", placeholder: "Điểm (0 - 10)" });
        const genresInput = el("input", { class: "field", value: (titleObj.genres || []).join(", "), placeholder: "Thể loại, cách nhau bởi dấu phẩy" });
        const overviewInput = el("textarea", {
            class: "field meta-textarea",
            rows: "4",
            placeholder: "Nhập mô tả / tóm tắt nội dung phim...",
        });
        overviewInput.value = titleObj.overview || "";

        const introStartInput = el("input", { class: "field", type: "number", min: "0", step: "1", value: titleObj.intro_start != null ? titleObj.intro_start : "", placeholder: "Intro bắt đầu (giây)" });
        const introEndInput = el("input", { class: "field", type: "number", min: "0", step: "1", value: titleObj.intro_end != null ? titleObj.intro_end : "", placeholder: "Intro kết thúc (giây)" });

        function refreshPosterPreview() {
            clear(previewFrame);
            const activeSrc = posterData || posterUrlInput.value.trim() || (!clearPoster ? titleObj.poster : "");
            previewFrame.appendChild(art(activeSrc, titleInput.value.trim() || titleObj.title));
        }
        refreshPosterPreview();

        async function handlePosterFile(file) {
            if (!file) return;
            try {
                const res = await compressImageFile(file, 600, 900, 0.84);
                posterData = res.dataUrl;
                clearPoster = false;
                posterUrlInput.value = "";
                posterNote.textContent = "Đã nén bìa gọn nhẹ: " + formatBytes(res.bytes) + " (" + res.width + "×" + res.height + ")";
                refreshPosterPreview();
            } catch (err) {
                toast(err.message || "Không xử lý được ảnh bìa");
            }
        }

        pickPosterBtn.addEventListener("click", function () { posterFileInput.click(); });
        posterFileInput.addEventListener("change", function () {
            handlePosterFile(posterFileInput.files && posterFileInput.files[0]);
            posterFileInput.value = "";
        });
        removePosterBtn.addEventListener("click", function () {
            posterData = "";
            posterUrlInput.value = "";
            clearPoster = true;
            posterNote.textContent = "Đã chọn xóa ảnh bìa tùy chỉnh";
            refreshPosterPreview();
        });
        posterUrlInput.addEventListener("input", function () {
            if (posterUrlInput.value.trim()) {
                posterData = "";
                clearPoster = false;
            }
            refreshPosterPreview();
        });
        titleInput.addEventListener("input", function () {
            if (!posterData && !posterUrlInput.value.trim() && (clearPoster || !titleObj.poster)) {
                refreshPosterPreview();
            }
        });

        previewFrame.addEventListener("dragover", function (e) {
            e.preventDefault();
            previewFrame.classList.add("is-drop");
        });
        previewFrame.addEventListener("dragleave", function () {
            previewFrame.classList.remove("is-drop");
        });
        previewFrame.addEventListener("drop", function (e) {
            e.preventDefault();
            previewFrame.classList.remove("is-drop");
            const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
            if (file && file.type.indexOf("image/") === 0) handlePosterFile(file);
        });

        pickBackdropBtn.addEventListener("click", function () { backdropFileInput.click(); });
        backdropFileInput.addEventListener("change", async function () {
            const file = backdropFileInput.files && backdropFileInput.files[0];
            backdropFileInput.value = "";
            if (!file) return;
            try {
                const res = await compressImageFile(file, 1280, 720, 0.82);
                backdropData = res.dataUrl;
                clearBackdrop = false;
                backdropUrlInput.value = "";
                toast("Đã nén ảnh nền: " + formatBytes(res.bytes));
            } catch (err) {
                toast(err.message || "Không xử lý được ảnh nền");
            }
        });

        // Quick Genre Chips
        const genreChipsRow = el("div", { class: "meta-genre-chips" }, QUICK_GENRES.map(function (g) {
            return el("button", {
                class: "chip-btn",
                type: "button",
                text: "+ " + g,
                onclick: function () {
                    const cur = genresInput.value.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
                    if (cur.indexOf(g) === -1) cur.push(g);
                    genresInput.value = cur.join(", ");
                },
            });
        }));

        // Online Search Handler
        async function runOnlineSearch() {
            const q = searchField.value.trim();
            if (!q) return;
            searchBtn.disabled = true;
            searchResultsBox.hidden = false;
            clear(searchResultsBox);
            searchResultsBox.appendChild(el("div", { class: "palette-empty", text: "Đang tìm bìa và mô tả..." }));
            try {
                const res = await fetch("/api/meta/search?q=" + encodeURIComponent(q) + "&kind=" + encodeURIComponent(titleObj.kind || "movie"));
                const data = await res.json();
                const list = (data && data.results) || [];
                clear(searchResultsBox);
                if (!list.length) {
                    searchResultsBox.appendChild(el("div", { class: "palette-empty", text: "Không tìm thấy kết quả tự động. Bạn vẫn có thể tải ảnh hoặc dán link trực tiếp bên dưới." }));
                    return;
                }
                list.forEach(function (item) {
                    const row = el("button", {
                        class: "meta-result-item",
                        type: "button",
                        onclick: function () {
                            if (item.title) titleInput.value = item.title;
                            if (item.alt_title) altInput.value = item.alt_title;
                            if (item.year) yearInput.value = String(item.year);
                            if (item.rating) ratingInput.value = String(item.rating);
                            if (item.genres && item.genres.length) genresInput.value = item.genres.join(", ");
                            if (item.overview) overviewInput.value = item.overview;
                            if (item.poster_url) {
                                posterData = "";
                                clearPoster = false;
                                posterUrlInput.value = item.poster_url;
                                posterNote.textContent = "Dùng link ảnh trực tuyến (0 KB ổ đĩa)";
                            }
                            if (item.backdrop_url) {
                                backdropData = "";
                                clearBackdrop = false;
                                backdropUrlInput.value = item.backdrop_url;
                            }
                            refreshPosterPreview();
                            searchResultsBox.hidden = true;
                            toast("Đã điền thông tin từ " + item.source + " — bấm Lưu để hoàn tất");
                        },
                    }, [
                        el("div", { class: "palette-thumb" }, art(item.poster_url, item.title)),
                        el("div", { class: "palette-text" }, [
                            el("div", { class: "palette-name", text: item.title + (item.year ? " (" + item.year + ")" : "") }),
                            el("div", { class: "palette-sub", text: [item.source, (item.genres || []).join(", "), item.overview].filter(Boolean).join(" — ") }),
                        ]),
                    ]);
                    searchResultsBox.appendChild(row);
                });
            } catch (_err) {
                clear(searchResultsBox);
                searchResultsBox.appendChild(el("div", { class: "palette-empty", text: "Lỗi kết nối khi tìm kiếm tự động." }));
            } finally {
                searchBtn.disabled = false;
            }
        }

        searchBtn.addEventListener("click", runOnlineSearch);
        searchField.addEventListener("keydown", function (e) {
            if (e.key === "Enter") {
                e.preventDefault();
                runOnlineSearch();
            }
        });

        // Save & Reset Actions
        const saveMetaBtn = el("button", { class: "btn btn-primary", type: "button", text: "Lưu bìa & mô tả" });
        const resetMetaBtn = el("button", {
            class: "btn btn-ghost",
            type: "button",
            text: "Khôi phục mặc định",
            hidden: !titleObj.has_custom_meta,
        });

        let modalOverlay = null;

        saveMetaBtn.addEventListener("click", async function () {
            saveMetaBtn.disabled = true;
            try {
                const yearVal = parseInt(yearInput.value, 10);
                const rateVal = parseFloat(ratingInput.value);
                const iStart = parseFloat(introStartInput.value);
                const iEnd = parseFloat(introEndInput.value);
                const body = {
                    title: titleInput.value.trim(),
                    alt_title: altInput.value.trim(),
                    year: Number.isFinite(yearVal) ? yearVal : null,
                    rating: Number.isFinite(rateVal) ? rateVal : null,
                    genres: genresInput.value.trim(),
                    overview: overviewInput.value.trim(),
                    poster_url: posterUrlInput.value.trim(),
                    backdrop_url: backdropUrlInput.value.trim(),
                    poster_data: posterData,
                    backdrop_data: backdropData,
                    clear_poster: clearPoster,
                    clear_backdrop: clearBackdrop,
                    intro_start: Number.isFinite(iStart) ? iStart : null,
                    intro_end: Number.isFinite(iEnd) ? iEnd : null,
                };
                const res = await fetch("/api/title/" + encodeURIComponent(titleObj.key) + "/meta", {
                    method: "POST",
                    headers: adminHeaders({ "Content-Type": "application/json" }),
                    body: JSON.stringify(body),
                });
                const data = await res.json();
                if (!res.ok) throw new Error((data && data.detail) || "Không thể lưu thông tin");
                toast("Đã cập nhật bìa & mô tả phim");
                if (modalOverlay) closeOverlay(modalOverlay);
                if (typeof onSaved === "function" && data.title) onSaved(data.title);
            } catch (err) {
                toast(err.message || "Lỗi khi lưu thông tin phim");
            } finally {
                saveMetaBtn.disabled = false;
            }
        });

        resetMetaBtn.addEventListener("click", async function () {
            resetMetaBtn.disabled = true;
            try {
                const res = await fetch("/api/title/" + encodeURIComponent(titleObj.key) + "/meta", {
                    method: "DELETE",
                    headers: adminHeaders(),
                });
                const data = await res.json();
                if (!res.ok) throw new Error((data && data.detail) || "Không thể khôi phục");
                toast("Đã khôi phục thông tin gốc");
                if (modalOverlay) closeOverlay(modalOverlay);
                if (typeof onSaved === "function" && data.title) onSaved(data.title);
            } catch (err) {
                toast(err.message || "Lỗi khi khôi phục");
            } finally {
                resetMetaBtn.disabled = false;
            }
        });

        modalOverlay = dialog("Chỉnh sửa bìa & mô tả phim", [
            el("div", { class: "dialog-section" }, [
                el("div", { class: "field-row", style: "margin-top:0" }, [searchField, searchBtn]),
                searchResultsBox,
            ]),
            el("div", { class: "meta-editor-grid" }, [
                el("div", { class: "meta-editor-left" }, [
                    previewFrame,
                    posterNote,
                    posterFileInput,
                    backdropFileInput,
                    el("div", { class: "field-row" }, [pickPosterBtn, removePosterBtn]),
                    posterUrlInput,
                    el("div", { class: "field-row" }, [backdropUrlInput, pickBackdropBtn]),
                ]),
                el("div", { class: "meta-editor-right" }, [
                    el("label", { class: "meta-label" }, ["Tên phim hiển thị", titleInput]),
                    el("label", { class: "meta-label" }, ["Tên phụ / Tên gốc", altInput]),
                    el("div", { class: "meta-two-col" }, [
                        el("label", { class: "meta-label" }, ["Năm phát hành", yearInput]),
                        el("label", { class: "meta-label" }, ["Điểm đánh giá", ratingInput]),
                    ]),
                    el("label", { class: "meta-label" }, ["Thể loại", genresInput]),
                    genreChipsRow,
                    el("label", { class: "meta-label" }, ["Mô tả nội dung", overviewInput]),
                    el("div", { class: "meta-two-col" }, [
                        el("label", { class: "meta-label" }, ["Intro từ (giây)", introStartInput]),
                        el("label", { class: "meta-label" }, ["Intro đến (giây)", introEndInput]),
                    ]),
                ]),
            ]),
            el("div", { class: "meta-editor-foot" }, [
                resetMetaBtn,
                el("div", { style: "margin-left:auto;display:flex;gap:8px" }, [saveMetaBtn]),
            ]),
        ], "dialog-wide");

        // Support Ctrl+V clipboard image paste while editor is open
        modalOverlay.addEventListener("paste", function (e) {
            const items = (e.clipboardData && e.clipboardData.items) || [];
            for (let i = 0; i < items.length; i += 1) {
                if (items[i].type && items[i].type.indexOf("image/") === 0) {
                    const file = items[i].getAsFile();
                    if (file) {
                        e.preventDefault();
                        handlePosterFile(file);
                        break;
                    }
                }
            }
        });
    }

    /* Command palette ------------------------------------------------------- */
    let libraryPromise = null;

    function getLibrary() {
        if (window.__RN_LIBRARY__) return Promise.resolve(window.__RN_LIBRARY__);
        if (!libraryPromise) {
            libraryPromise = fetch("/api/videos")
                .then(function (res) { return res.ok ? res.json() : { titles: [] }; })
                .catch(function () { return { titles: [] }; });
        }
        return libraryPromise;
    }

    function buildSearchIndex(library) {
        const items = [];
        (library.titles || []).forEach(function (t) {
            items.push({
                kind: "title",
                href: "/title/" + t.key,
                name: t.title,
                sub: [t.kind === "series" ? "Phim bộ, " + t.episode_count + " tập" : "Phim lẻ", t.year].filter(Boolean).join(", "),
                image: t.poster,
                fallback: t.title,
                hay: normalize([t.title, t.alt_title, t.name, (t.genres || []).join(" "), t.year].join(" ")),
                modified: t.modified_time || "",
            });
            if (t.kind === "series") {
                (t.episodes || []).forEach(function (ep, i) {
                    const label = episodeLabel(ep, i);
                    const name = episodeName(ep);
                    items.push({
                        kind: "episode",
                        href: "/watch/" + ep.key,
                        name: label + (name ? ": " + name : ""),
                        sub: t.title + (ep.season ? ", " + ep.season : ""),
                        image: ep.thumb || t.backdrop,
                        fallback: t.title,
                        hay: normalize([t.title, ep.name, ep.title, label, ep.season].join(" ")),
                        modified: ep.modified_time || "",
                    });
                });
            }
        });
        return items;
    }

    function openPalette() {
        if (document.querySelector(".palette")) return;
        const input = el("input", {
            class: "palette-input", type: "search", placeholder: "Tìm phim, tên tập, thể loại...",
            autocomplete: "off", spellcheck: "false", "aria-label": "Tìm kiếm",
        });
        const results = el("div", { class: "palette-results", role: "listbox" });
        const overlay = el("div", { class: "overlay" }, el("div", { class: "palette", role: "dialog", "aria-modal": "true", "aria-label": "Tìm kiếm" }, [
            el("div", { class: "palette-input-row" }, [icon("search"), input, el("kbd", { text: "Esc" })]),
            results,
            el("div", { class: "palette-foot" }, [
                el("span", null, [el("kbd", { text: "↑↓" }), "chọn"]),
                el("span", null, [el("kbd", { text: "Enter" }), "mở"]),
            ]),
        ]));
        openOverlay(overlay);
        input.focus();

        let index = [];
        let visible = [];
        let active = 0;

        function setActive(i) {
            const nodes = results.querySelectorAll(".palette-item");
            if (!nodes.length) return;
            active = (i + nodes.length) % nodes.length;
            nodes.forEach(function (n, j) {
                n.classList.toggle("is-active", j === active);
                n.setAttribute("aria-selected", j === active ? "true" : "false");
            });
            nodes[active].scrollIntoView({ block: "nearest" });
        }

        function render() {
            const q = normalize(input.value.trim());
            clear(results);
            let titles;
            let episodes;
            if (!q) {
                titles = index.filter(function (it) { return it.kind === "title"; })
                    .sort(function (a, b) { return String(b.modified).localeCompare(String(a.modified)); })
                    .slice(0, 6);
                episodes = [];
            } else {
                const terms = q.split(/\s+/);
                const match = function (it) { return terms.every(function (t) { return it.hay.indexOf(t) !== -1; }); };
                titles = index.filter(function (it) { return it.kind === "title" && match(it); }).slice(0, 8);
                episodes = index.filter(function (it) { return it.kind === "episode" && match(it); }).slice(0, 8);
            }
            visible = titles.concat(episodes);
            if (!visible.length) {
                results.appendChild(el("div", { class: "palette-empty", text: q ? "Không có phim hay tập nào khớp với \u201c" + input.value.trim() + "\u201d." : "Thư viện đang trống." }));
                return;
            }
            const group = function (label, list) {
                if (!list.length) return;
                results.appendChild(el("div", { class: "palette-group", text: label }));
                list.forEach(function (it) {
                    const thumb = el("div", { class: "palette-thumb" + (it.kind === "episode" ? " is-wide" : "") },
                        art(it.image, it.fallback, { landscape: it.kind === "episode" }));
                    results.appendChild(el("a", { class: "palette-item", href: it.href, role: "option" }, [
                        thumb,
                        el("div", { class: "palette-text" }, [
                            el("div", { class: "palette-name", text: it.name }),
                            el("div", { class: "palette-sub", text: it.sub }),
                        ]),
                    ]));
                });
            };
            group(q ? "Phim" : "Mới cập nhật", titles);
            group("Tập phim", episodes);
            setActive(0);
        }

        input.addEventListener("input", render);
        input.addEventListener("keydown", function (e) {
            if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive(active + 1);
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive(active - 1);
            } else if (e.key === "Enter") {
                const node = results.querySelectorAll(".palette-item")[active];
                if (node) window.location.href = node.getAttribute("href");
            }
        });

        results.appendChild(el("div", { class: "palette-empty", text: "Đang tải thư viện..." }));
        getLibrary().then(function (lib) {
            index = buildSearchIndex(lib);
            render();
        });
    }

    /* Page chrome ----------------------------------------------------------- */
    function initChrome(options) {
        const opts = options || {};
        pageShortcuts = opts.shortcuts || [];
        hydrateIcons(document);

        const nav = document.getElementById("topnav");
        if (nav) {
            const update = function () {
                nav.classList.toggle("is-solid", window.scrollY > 24 || Boolean(opts.solidNav));
            };
            update();
            window.addEventListener("scroll", update, { passive: true });
        }

        document.addEventListener("click", function (e) {
            const trigger = e.target.closest("[data-action]");
            if (!trigger) return;
            const action = trigger.dataset.action;
            if (action === "palette") {
                e.preventDefault();
                openPalette();
            } else if (action === "settings") {
                e.preventDefault();
                openSettings();
            } else if (action === "shortcuts") {
                e.preventDefault();
                openShortcuts();
            }
        });

        document.addEventListener("keydown", function (e) {
            const tag = (e.target && e.target.tagName) || "";
            const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target && e.target.isContentEditable);
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
                e.preventDefault();
                openPalette();
                return;
            }
            if (e.key === "Escape" && closeTopOverlay()) {
                e.preventDefault();
                return;
            }
            if (typing || e.ctrlKey || e.metaKey || e.altKey || overlayStack.length) return;
            if (e.key === "/") {
                e.preventDefault();
                openPalette();
            } else if (e.key === "?") {
                e.preventDefault();
                openShortcuts();
            }
        });
    }

    /* Rails: edge fade masks, arrows & desktop drag-to-scroll ------------ */
    let railResizeBound = false;

    function updateRailState(railOrId) {
        const rail = typeof railOrId === "string" ? document.getElementById(railOrId) : railOrId;
        if (!rail) return;
        const canLeft = rail.scrollLeft > 6;
        const canRight = rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 6;
        if (rail.id) {
            const prev = document.querySelector('[data-rail-prev="' + rail.id + '"]');
            const next = document.querySelector('[data-rail-next="' + rail.id + '"]');
            if (prev) prev.disabled = !canLeft;
            if (next) next.disabled = !canRight;
        }
        const wrap = rail.closest(".rail-wrap");
        if (wrap) {
            wrap.classList.toggle("has-left", canLeft);
            wrap.classList.toggle("has-right", canRight);
        }
    }

    function wireRails(root) {
        const scope = root || document;
        scope.querySelectorAll("[data-rail-prev], [data-rail-next]").forEach(function (btn) {
            if (btn.dataset.railBtnWired) return;
            btn.dataset.railBtnWired = "1";
            const isPrev = Boolean(btn.dataset.railPrev);
            const railId = btn.dataset.railPrev || btn.dataset.railNext;
            const rail = document.getElementById(railId);
            if (!rail) return;
            btn.addEventListener("click", function () {
                const delta = Math.max(280, Math.round(rail.clientWidth * 0.8));
                rail.scrollBy({ left: isPrev ? -delta : delta, behavior: "smooth" });
            });
        });

        scope.querySelectorAll(".rail-track").forEach(function (rail) {
            if (rail.dataset.railWired) return;
            rail.dataset.railWired = "1";
            rail.addEventListener("scroll", function () { updateRailState(rail); }, { passive: true });

            let pointerDown = false;
            let dragged = false;
            let startX = 0;
            let startScroll = 0;

            rail.addEventListener("pointerdown", function (e) {
                if (e.pointerType !== "mouse" || e.button !== 0) return;
                if (e.target && e.target.closest("button, input, select, textarea")) return;
                if (rail.scrollWidth <= rail.clientWidth + 4) return;
                pointerDown = true;
                dragged = false;
                startX = e.clientX;
                startScroll = rail.scrollLeft;
            });

            window.addEventListener("pointermove", function (e) {
                if (!pointerDown) return;
                const dx = e.clientX - startX;
                if (!dragged && Math.abs(dx) > 6) {
                    dragged = true;
                    rail.classList.add("is-dragging");
                }
                if (dragged) {
                    rail.scrollLeft = startScroll - dx;
                }
            });

            function endDrag() {
                if (!pointerDown) return;
                pointerDown = false;
                if (dragged) {
                    rail.classList.remove("is-dragging");
                    setTimeout(function () { dragged = false; }, 0);
                }
            }

            window.addEventListener("pointerup", endDrag);
            window.addEventListener("pointercancel", endDrag);

            rail.addEventListener("click", function (e) {
                if (dragged) {
                    e.preventDefault();
                    e.stopPropagation();
                    dragged = false;
                }
            }, true);

            updateRailState(rail);
        });

        if (!railResizeBound) {
            railResizeBound = true;
            window.addEventListener("resize", function () {
                document.querySelectorAll(".rail-track").forEach(updateRailState);
            }, { passive: true });
        }
    }

    function hasOpenOverlay() {
        return overlayStack.length > 0;
    }

    window.RN = {
        KEYS: KEYS,
        store: store,
        viewerId: viewerId,
        collator: collator,
        normalize: normalize,
        debounce: debounce,
        formatBytes: formatBytes,
        formatClock: formatClock,
        formatDuration: formatDuration,
        formatRemaining: formatRemaining,
        formatDate: formatDate,
        isNew: isNew,
        el: el,
        clear: clear,
        icon: icon,
        setIcon: setIcon,
        hydrateIcons: hydrateIcons,
        adminHeaders: adminHeaders,
        hues: hues,
        art: art,
        placeholder: placeholder,
        readLocalProgress: readLocalProgress,
        writeLocalProgress: writeLocalProgress,
        localProgressMap: localProgressMap,
        syncProgress: syncProgress,
        removeProgress: removeProgress,
        progressState: progressState,
        titleVideoKeys: titleVideoKeys,
        titleProgress: titleProgress,
        episodeLabel: episodeLabel,
        episodeName: episodeName,
        playAction: playAction,
        isSaved: isSaved,
        toggleSaved: toggleSaved,
        savedMap: savedMap,
        toast: toast,
        copyText: copyText,
        dialog: dialog,
        openPalette: openPalette,
        openSettings: openSettings,
        openShortcuts: openShortcuts,
        openMetaEditor: openMetaEditor,
        updateRailState: updateRailState,
        wireRails: wireRails,
        hasOpenOverlay: hasOpenOverlay,
        initChrome: initChrome,
    };
})();
