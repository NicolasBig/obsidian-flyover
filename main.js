// Flyover — a note minimap, by Nicolas Bigot.
// Fork and rewrite of "Note Minimap" 1.2.0 by Yair Segel (MIT License, see LICENSE).
// Differences with the original:
//  - no hidden helper notes in the right sidebar: the note is rendered once with
//    MarkdownRenderer into the minimap itself, so nothing is left in workspace.json;
//  - the minimap lives in the app DOM (no iframe), so it inherits the active theme,
//    snippets and Style Settings classes, and follows them live;
//  - proportional scrolling (like VS Code): a long note's minimap scrolls with the
//    note, so the slider always reaches the end;
//  - follows typing live (reads the editor, not the saved file) and lines up the
//    minimap with the note at every heading, so clicks land where they point.

const {
    Plugin,
    PluginSettingTab,
    Setting,
    MarkdownView,
    MarkdownRenderer,
    Component,
    Notice,
    debounce,
    getFrontMatterInfo,
} = require("obsidian");

// Queries (Dataview, Tasks, search, Bases) would run a second time inside the minimap:
// there they are shown as plain code. Inline Dataview (`= …`, `$= …`) stays plain text.
const QUERY_FENCE = /^([ \t]*(?:`{3,}|~{3,})[ \t]*)(?:dataviewjs|dataview|tasks|query|base)\b/gim;
const lighten = (text) => text.replace(QUERY_FENCE, "$1text").replace(/`(\$?=)/g, "`\u200b$1");

// Piecewise-linear interpolation through increasing anchor points xs -> ys.
const interp = (xs, ys, x) => {
    let i = 1;
    while (i < xs.length - 1 && x > xs[i]) i++;
    const x0 = xs[i - 1], x1 = xs[i], y0 = ys[i - 1], y1 = ys[i];
    return x1 > x0 ? y0 + ((x - x0) * (y1 - y0)) / (x1 - x0) : y0;
};

// Doc positions of the note's own headings (not in code blocks, callouts or the frontmatter).
const headingPositions = (doc) => {
    const out = [];
    let fence = null;
    for (let n = 1; n <= doc.lines; n++) {
        const line = doc.line(n), t = line.text;
        if (n === 1 && t === "---") {
            while (n < doc.lines && doc.line(++n).text !== "---");
            continue;
        }
        const f = /^\s*(`{3,}|~{3,})/.exec(t);
        if (f) {
            if (!fence) fence = f[1];
            else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
            continue;
        }
        if (!fence && /^#{1,6}[ \t]/.test(t)) out.push(line.from);
    }
    return out;
};

const DEFAULTS = {
    enabledByDefault: true,
    scale: 0.13,
    minimapOpacity: 0.5,
    sliderOpacity: 0.3,
    topOffset: 0,
};

class Minimap {
    constructor(plugin, view) {
        this.plugin = plugin;
        this.view = view;
        this.path = null; // file currently rendered
        this.renderId = 0;
        this.component = null;
        this.frame = 0;
        this.shift = 0; // map offset in px (long notes)
        this.H = 0; // scaled map height
        this.width = 0; // box width published to other plugins
        this.dirty = false; // changed while hidden: render when shown again
        this.heads = { doc: null, pos: [] }; // heading positions, cached per editor document

        const el = view.contentEl;
        const win = (this.win = el.win || window); // popout windows have their own frame loop and observers
        this.box = el.createDiv({ cls: "flyover-box" });
        this.map = this.box.createDiv({ cls: "flyover-map" });
        this.map.inert = true; // rendered links/checkboxes must not take focus or clicks
        this.slider = this.box.createDiv({ cls: "flyover-slider" });
        this.button = view.addAction("map", "Flyover", () =>
            this.setEnabled(!this.enabled)
        );

        // Typing re-renders half a second after the last key; a hidden minimap waits until it is shown.
        this.renderSoon = debounce(() => {
            if (this.box.isShown()) this.render();
            else this.dirty = true;
        }, 500, true);
        this.requestSync = () => {
            if (!this.frame)
                this.frame = win.requestAnimationFrame(() => {
                    this.frame = 0;
                    this.sync();
                });
        };
        // scroll does not bubble: listen in capture phase so both edit and read scrollers are covered
        el.addEventListener("scroll", this.requestSync, true);
        this.resizeObserver = new win.ResizeObserver(this.requestSync);
        this.resizeObserver.observe(el);
        this.resizeObserver.observe(this.map); // images, embeds, Dataview loading later

        this.box.addEventListener("pointerdown", (e) => this.onPointerDown(e));
        this.box.addEventListener(
            "wheel",
            (e) => {
                const s = this.scroller();
                if (!s) return;
                s.scrollTop += e.deltaY;
                e.preventDefault();
            },
            { passive: false }
        );

        this.applySettings();
        this.setEnabled(plugin.settings.enabledByDefault);
    }

    scroller() {
        return this.view.getMode() === "preview"
            ? this.view.previewMode?.containerEl.querySelector(".markdown-preview-view") // first match is the reading view itself, not an embed
            : this.view.editor?.cm?.scrollDOM;
    }

    setEnabled(on) {
        this.enabled = on;
        this.box.toggle(on);
        this.view.contentEl.toggleClass("flyover-on", on);
        this.button.toggleClass("is-active", on);
        if (on) this.render();
        else this.publishWidth(0);
    }

    applySettings() {
        const s = this.plugin.settings;
        this.box.style.setProperty("--flyover-bg", `${Math.round(s.minimapOpacity * 100)}%`);
        this.box.style.setProperty("--flyover-slider-opacity", s.sliderOpacity);
        this.requestSync();
    }

    async render() {
        const file = this.view.file;
        if (!this.enabled || !file) return;
        const id = ++this.renderId;
        this.path = file.path;
        this.dirty = false;

        // What the view holds now (typing included), not the last saved file.
        // Properties are not part of the note body in the editor either.
        let text = this.view.getViewData?.() ?? (await this.plugin.app.vault.cachedRead(file));
        text = lighten(text.slice(getFrontMatterInfo(text).contentStart));

        // Render next to the old content (attached, so post-processors can measure), then swap.
        const comp = new Component();
        comp.load();
        const content = this.map.createDiv({ cls: "markdown-rendered" });
        content.style.cssText = "position:absolute;visibility:hidden;width:100%";
        try {
            await MarkdownRenderer.render(this.plugin.app, text, content, file.path, comp);
        } catch (e) {
            console.error("Flyover: render failed", file.path, e); // keep the previous map
            content.remove();
            comp.unload();
            return;
        }

        if (id !== this.renderId || !this.box.isConnected) {
            content.remove();
            comp.unload();
            return;
        }
        content.style.cssText = "";
        this.map.replaceChildren(content);
        this.component?.unload();
        this.component = comp;
        this.requestSync();
    }

    // Note y (px in the scroller) -> minimap y (px in the scaled map), through anchor points:
    // the top, every heading found in both (source and live preview), and the bottom.
    // Reading view uses the same renderer as the minimap, so the two ends are enough there.
    anchors(s, k) {
        const N = [0], M = [0];
        const cm = this.view.getMode() === "source" && this.view.editor?.cm;
        const content = this.map.firstElementChild;
        if (cm && content) {
            if (this.heads.doc !== cm.state.doc) this.heads = { doc: cm.state.doc, pos: headingPositions(cm.state.doc) };
            const hs = content.querySelectorAll(":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6");
            if (hs.length && hs.length === this.heads.pos.length) {
                const docTop = cm.documentTop - s.getBoundingClientRect().top + s.scrollTop;
                const mapTop = content.getBoundingClientRect().top; // already scaled by the transform
                hs.forEach((h, i) => {
                    const n = docTop + cm.lineBlockAt(this.heads.pos[i]).top, m = h.getBoundingClientRect().top - mapTop;
                    if (n > N[N.length - 1] && m > M[M.length - 1]) { N.push(n); M.push(m); }
                });
            }
        }
        N.push(Math.max(s.scrollHeight, N[N.length - 1] + 1));
        M.push(Math.max(this.H, M[M.length - 1] + 1));
        return [N, M];
    }

    // Proportional mapping. r = scroll fraction of the note (0..1). When the map (height H) is taller
    // than the box (height V), the map itself shifts by r * (H - V); the slider covers the visible part.
    sync() {
        const s = this.scroller();
        if (!this.enabled || !s || !s.scrollHeight) return;
        const k = this.plugin.settings.scale;

        // Start below whatever sits above the note's scroller (toolbars from other plugins), plus the user offset.
        const ref = this.box.offsetParent || this.view.contentEl; // the box is positioned against its offset parent
        const top = s.getBoundingClientRect().top - ref.getBoundingClientRect().top;
        this.box.style.top = `${Math.max(0, top) + this.plugin.settings.topOffset}px`;

        const sizer = s.querySelector(".cm-sizer, .markdown-preview-sizer");
        const width = sizer?.offsetWidth || s.clientWidth;
        this.map.style.width = `${width}px`;
        this.box.style.width = `${width * k}px`;
        this.publishWidth(width * k);

        this.H = this.map.offsetHeight * k;
        this.V = this.box.clientHeight;
        [this.N, this.M] = this.anchors(s, k);
        const { y, h } = this.slot(s, s.scrollTop);
        this.map.style.transform = `translateY(${-this.shift}px) scale(${k})`;
        this.slider.style.height = `${h}px`;
        this.slider.style.transform = `translateY(${y}px)`;
    }

    // Slider top and height in the box for a given scroll position (sets this.shift).
    slot(s, scrollTop) {
        const range = s.scrollHeight - s.clientHeight;
        this.shift = Math.max(0, this.H - this.V) * (range > 0 ? scrollTop / range : 0);
        const a = interp(this.N, this.M, scrollTop), b = interp(this.N, this.M, scrollTop + s.clientHeight);
        const h = Math.min(this.V, Math.max(8, b - a));
        return { y: Math.min(Math.max(0, a - this.shift), Math.max(0, Math.min(this.H, this.V) - h)), h };
    }

    // --flyover-width on the note: other plugins (Margin comments) keep their margin clear of the minimap.
    // Their layout may narrow the note, which narrows the minimap: a 2 px threshold stops that loop.
    publishWidth(w) {
        if (Math.abs(w - this.width) <= 2 && w) return;
        this.width = w;
        if (w) this.view.contentEl.style.setProperty("--flyover-width", `${Math.round(w)}px`);
        else this.view.contentEl.style.removeProperty("--flyover-width");
    }

    onPointerDown(e) {
        const s = this.scroller();
        if (!s || e.button !== 0 || !this.N) return;
        e.preventDefault();
        const top = () => this.box.getBoundingClientRect().top;
        const range = () => s.scrollHeight - s.clientHeight;
        let sliderTop = this.slider.getBoundingClientRect().top;
        const sliderH = this.slider.offsetHeight;

        let grab = e.clientY - sliderTop;
        if (grab < 0 || grab > sliderH) {
            // Click outside the slider: bring the clicked spot of the note to the middle of the screen.
            const noteY = interp(this.M, this.N, e.clientY - top() + this.shift);
            s.scrollTop = noteY - s.clientHeight / 2;
            this.sync();
            sliderTop = this.slider.getBoundingClientRect().top;
            grab = Math.min(sliderH, Math.max(0, e.clientY - sliderTop));
        }

        // Drag: find the scroll position that puts the slider under the pointer (the slider's place grows with it).
        const move = (ev) => {
            const want = ev.clientY - top() - grab;
            let lo = 0, hi = Math.max(0, range());
            for (let i = 0; i < 24 && hi - lo > 0.5; i++) {
                const mid = (lo + hi) / 2;
                if (this.slot(s, mid).y < want) lo = mid; else hi = mid;
            }
            s.scrollTop = (lo + hi) / 2;
        };
        const end = () => {
            this.box.onpointermove = this.box.onpointerup = this.box.onpointercancel = null;
            this.box.removeClass("is-dragging");
        };
        this.box.setPointerCapture(e.pointerId); // no document-level listeners, works in popout windows
        this.box.addClass("is-dragging");
        this.box.onpointermove = move;
        this.box.onpointerup = this.box.onpointercancel = end;
    }

    destroy() {
        this.renderId++;
        this.win.cancelAnimationFrame(this.frame);
        this.renderSoon.cancel();
        this.resizeObserver.disconnect();
        this.view.contentEl.removeEventListener("scroll", this.requestSync, true);
        this.view.contentEl.removeClass("flyover-on");
        this.publishWidth(0);
        this.component?.unload();
        this.box.remove();
        this.button.remove();
    }
}

class Flyover extends Plugin {
    async onload() {
        this.settings = Object.assign({}, DEFAULTS, await this.loadData());
        this.maps = new Map(); // MarkdownView -> Minimap
        this.addSettingTab(new MinimapSettingTab(this));

        const refresh = () => this.refresh();
        this.app.workspace.onLayoutReady(refresh);
        this.registerEvent(this.app.workspace.on("layout-change", refresh));
        this.registerEvent(this.app.workspace.on("active-leaf-change", refresh));
        this.registerEvent(this.app.workspace.on("file-open", refresh));
        this.registerEvent(
            this.app.vault.on("modify", (file) => {
                for (const m of this.maps.values()) if (m.view.file === file) m.renderSoon();
            })
        );
        this.registerEvent(
            this.app.workspace.on("editor-change", (editor, info) => {
                for (const m of this.maps.values()) if (m.view === info || m.view.editor === editor) m.renderSoon();
            })
        );

        // One-off cleanup of the hidden copies left by the original plugin.
        this.addCommand({
            id: "close-sidebar-note-copies",
            name: "Fermer les notes ouvertes dans le panneau de droite (copies laissées par Note Minimap)",
            callback: () => {
                const leaves = this.app.workspace
                    .getLeavesOfType("markdown")
                    .filter((l) => l.getRoot() === this.app.workspace.rightSplit);
                leaves.forEach((l) => l.detach());
                new Notice(`${leaves.length} note(s) fermée(s) dans le panneau de droite.`);
            },
        });
    }

    refresh() {
        const ws = this.app.workspace;
        const seen = new Set();
        for (const leaf of ws.getLeavesOfType("markdown")) {
            const root = leaf.getRoot();
            if (root === ws.leftSplit || root === ws.rightSplit) continue; // sidebars never get a minimap
            const view = leaf.view;
            if (!(view instanceof MarkdownView)) continue; // deferred (not yet loaded) tabs
            seen.add(view);
            let m = this.maps.get(view);
            if (!m) this.maps.set(view, (m = new Minimap(this, view)));
            else if (m.enabled && (m.path !== view.file?.path || (m.dirty && m.box.isShown()))) m.render();
            else m.requestSync(); // mode switch, resize
        }
        for (const [view, m] of this.maps)
            if (!seen.has(view)) {
                m.destroy();
                this.maps.delete(view);
            }
    }

    async saveSettings() {
        await this.saveData(this.settings);
        for (const m of this.maps.values()) m.applySettings();
    }

    onunload() {
        for (const m of this.maps.values()) m.destroy();
        this.maps.clear();
    }
}

class MinimapSettingTab extends PluginSettingTab {
    constructor(plugin) {
        super(plugin.app, plugin);
        this.plugin = plugin;
    }

    display() {
        const { containerEl } = this;
        const s = this.plugin.settings;
        containerEl.empty();

        new Setting(containerEl)
            .setName("Activée par défaut")
            .setDesc("Le bouton en haut de chaque note l'active ou la désactive pour cette note.")
            .addToggle((t) =>
                t.setValue(s.enabledByDefault).onChange((v) => {
                    s.enabledByDefault = v;
                    this.plugin.saveSettings();
                })
            );

        const slider = (name, desc, key, min, max, step) =>
            new Setting(containerEl)
                .setName(name)
                .setDesc(desc)
                .addSlider((sl) =>
                    sl
                        .setLimits(min, max, step)
                        .setValue(s[key])
                        .setDynamicTooltip()
                        .onChange((v) => {
                            s[key] = v;
                            this.plugin.saveSettings();
                        })
                );

        slider("Échelle", "Taille de la minimap par rapport à la note.", "scale", 0.05, 0.3, 0.01);
        slider("Opacité du fond", "Opacité du fond de la minimap.", "minimapOpacity", 0, 1, 0.01);
        slider("Opacité du curseur", "Opacité de la zone qui montre la partie visible.", "sliderOpacity", 0.05, 1, 0.01);
        slider("Décalage en haut", "Décalage supplémentaire en pixels. Les barres d'outils des autres plugins sont déjà évitées.", "topOffset", 0, 100, 1);
    }
}

module.exports = Flyover;
Object.assign(module.exports, { interp, lighten, headingPositions }); // pour selftest.js
