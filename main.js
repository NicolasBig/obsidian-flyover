// Flyover — a note minimap, by Nicolas Bigot.
// Fork and rewrite of "Note Minimap" 1.2.0 by Yair Segel (MIT License, see LICENSE).
// Differences with the original:
//  - no hidden helper notes in the right sidebar: the note is rendered once with
//    MarkdownRenderer into the minimap itself, so nothing is left in workspace.json;
//  - the minimap lives in the app DOM (no iframe), so it inherits the active theme,
//    snippets and Style Settings classes, and follows them live;
//  - proportional scrolling (like VS Code): a long note's minimap scrolls with the
//    note, so the slider always reaches the end.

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
        this.track = 0; // slider travel in px
        this.shift = 0; // map offset in px (long notes)
        this.H = 0; // scaled map height
        this.width = 0; // box width published to other plugins

        const el = view.contentEl;
        this.box = el.createDiv({ cls: "flyover-box" });
        this.map = this.box.createDiv({ cls: "flyover-map" });
        this.map.inert = true; // rendered links/checkboxes must not take focus or clicks
        this.slider = this.box.createDiv({ cls: "flyover-slider" });
        this.button = view.addAction("map", "Flyover", () =>
            this.setEnabled(!this.enabled)
        );

        // Live typing reaches the file through autosave (~2 s), then this short debounce.
        this.renderSoon = debounce(() => this.render(), 800, true);
        this.requestSync = () => {
            if (!this.frame)
                this.frame = requestAnimationFrame(() => {
                    this.frame = 0;
                    this.sync();
                });
        };
        // scroll does not bubble: listen in capture phase so both edit and read scrollers are covered
        el.addEventListener("scroll", this.requestSync, true);
        this.resizeObserver = new ResizeObserver(this.requestSync);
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

        // Properties are not part of the note body in the editor either. Read from the text itself:
        // the metadata cache can still hold the old frontmatter position right after a modify.
        let text = await this.plugin.app.vault.cachedRead(file);
        text = text.slice(getFrontMatterInfo(text).contentStart);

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

    // Proportional mapping. r = scroll fraction of the note (0..1).
    // Map of height H in a box of height V: when H > V the map itself shifts by r * (H - V),
    // and the slider top is r * (min(H, V) - sliderHeight). Both ends are always reachable.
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

        const H = this.map.offsetHeight * k;
        const V = this.box.clientHeight;
        const range = s.scrollHeight - s.clientHeight;
        const r = range > 0 ? s.scrollTop / range : 0;
        const visible = Math.min(H, V);
        const sliderH = Math.min(visible, Math.max(8, (H * s.clientHeight) / s.scrollHeight));
        this.track = Math.max(0, visible - sliderH);
        this.shift = Math.max(0, H - V) * r;
        this.H = H;

        this.map.style.transform = `translateY(${-this.shift}px) scale(${k})`;
        this.slider.style.height = `${sliderH}px`;
        this.slider.style.transform = `translateY(${r * this.track}px)`;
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
        if (!s || e.button !== 0) return;
        e.preventDefault();
        const top = () => this.box.getBoundingClientRect().top;
        let sliderTop = this.slider.getBoundingClientRect().top;
        const sliderH = this.slider.offsetHeight;

        let grab = e.clientY - sliderTop;
        if (grab < 0 || grab > sliderH) {
            // Click outside the slider: bring the clicked spot of the note to the middle of the screen.
            const f = (e.clientY - top() + this.shift) / (this.H || 1);
            s.scrollTop = f * s.scrollHeight - s.clientHeight / 2;
            this.sync();
            sliderTop = this.slider.getBoundingClientRect().top;
            grab = Math.min(sliderH, Math.max(0, e.clientY - sliderTop));
        }

        const move = (ev) => {
            const y = ev.clientY - top() - grab;
            const r = this.track > 0 ? Math.min(1, Math.max(0, y / this.track)) : 0;
            s.scrollTop = r * (s.scrollHeight - s.clientHeight);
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
        cancelAnimationFrame(this.frame);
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
            else if (m.enabled && m.path !== view.file?.path) m.render();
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
