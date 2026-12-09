/**
 * Dropdowns drawn by the viewer itself (Sebastian 2026-11-30: "Dropdown menus from the Parameters panel are
 * displayed on the wrong monitor").
 *
 * A native <select> opens a list the browser draws outside the page. With the viewer popped out into a
 * window of its own on a second screen, that list could come up on the main window's screen. So a press
 * (or the keys that open it) on any <select> inside the viewer opens this list instead: a `.previz-menu`
 * box inside the viewer's own container, under the select, in whichever window the viewer is. Picking a
 * row sets the select's value and fires `input` and `change` as the browser would, so the code listening
 * to the select does not know the difference.
 *
 * Left native: a `multiple` select, a list box (`size` > 1), a disabled one, and any with `data-native-select`.
 */

/** The rows of `sel`: { head } for an <optgroup>, else { label, index, disabled, current }. Pure. */
export function selectMenuRows(sel) {
    const rows = [];
    let group = null;
    const opts = (sel && sel.options) ? [...sel.options] : [];
    opts.forEach((o, index) => {
        const g = o.parentNode && o.parentNode.tagName === "OPTGROUP" ? o.parentNode : null;
        if (g !== group) {
            group = g;
            if (g) rows.push({ head: g.label || "" });
        }
        if (o.hidden) return;
        rows.push({
            label: o.label || o.textContent || "",
            index,
            disabled: !!(o.disabled || (g && g.disabled)),
            current: index === sel.selectedIndex,
            title: o.title || "",
        });
    });
    return rows;
}

/** Whether a press on `sel` gets the viewer's list (see the file's comment). */
export function wantsSelectMenu(sel) {
    if (!sel || sel.tagName !== "SELECT") return false;
    if (sel.multiple || sel.disabled) return false;
    if (Number(sel.size) > 1) return false;
    if (sel.dataset && sel.dataset.nativeSelect !== undefined) return false;
    return true;
}

/** The keys that open a focused select's list (on a Mac the arrows open it too). */
const OPEN_KEYS = new Set([" ", "Enter", "ArrowDown", "ArrowUp", "F4"]);

export const SelectMenuMixin = {

    /** Once, on the viewer's container: it goes with the container into a popped-out window. */
    _selMenuInstall() {
        const c = this.container;
        if (!c || c._ivSelectMenu) return;
        c._ivSelectMenu = true;
        c.addEventListener("mousedown", (e) => this._selMenuPress(e), true);
        c.addEventListener("keydown", (e) => this._selMenuKey(e), true);
    },

    /**
     * A popped-out window's own document too: what the viewer puts on that page outside its container
     * (the install log's window) gets the same list. Presses inside the container are the container's.
     */
    _selMenuInstallDoc(doc) {
        if (!doc || doc._ivSelectMenu) return;
        doc._ivSelectMenu = true;
        const outside = (e) => {
            const path = e.composedPath ? e.composedPath() : [];
            return !(this.container && path.includes(this.container)) && this.container && this.container.ownerDocument === doc;
        };
        doc.addEventListener("mousedown", (e) => { if (outside(e)) this._selMenuPress(e); }, true);
        doc.addEventListener("keydown", (e) => { if (outside(e)) this._selMenuKey(e); }, true);
    },

    _selMenuTarget(e) {
        const path = e.composedPath ? e.composedPath() : [e.target];
        const t = path[0];
        if (!t || !t.closest) return null;
        // A press on an <option> of an open list box never gets here (those stay native).
        const sel = t.tagName === "SELECT" ? t : null;
        return wantsSelectMenu(sel) ? sel : null;
    },

    _selMenuPress(e) {
        if (e.button !== 0) return;
        const sel = this._selMenuTarget(e);
        if (!sel) return;
        // No native list: the browser opens it on this press.
        e.preventDefault();
        if (this._selMenu && this._selMenu.sel === sel) { this._selMenuClose(); return; }
        try { sel.focus({ preventScroll: true }); } catch (_) { /* not focusable */ }
        this.selectMenuOpen(sel);
    },

    _selMenuKey(e) {
        const m = this._selMenu;
        if (m) {
            // The open list takes the keys while it is up.
            if (this._selMenuNav(e)) { e.preventDefault(); e.stopPropagation(); }
            return;
        }
        if (!OPEN_KEYS.has(e.key) && !(e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp"))) return;
        if (e.ctrlKey || e.metaKey) return;
        const sel = this._selMenuTarget(e);
        if (!sel) return;
        e.preventDefault();
        e.stopPropagation();
        this.selectMenuOpen(sel);
    },

    /** The list of `sel` under it, inside the viewer. Answers the menu element. */
    selectMenuOpen(sel) {
        this._selMenuClose();
        const host = this.container;
        if (!host || !sel || !sel.isConnected) return null;
        if (this._previzCloseAddMenu) this._previzCloseAddMenu();
        const doc = host.ownerDocument;
        const menu = doc.createElement("div");
        menu.className = "previz-menu iv-select-menu";
        const items = [];
        for (const r of selectMenuRows(sel)) {
            if (r.head !== undefined) {
                menu.append(Object.assign(doc.createElement("div"), { className: "previz-menu-head", textContent: r.head }));
                continue;
            }
            const b = doc.createElement("button");
            b.type = "button";
            b.className = "previz-menu-item" + (r.current ? " cur" : "") + (r.disabled ? " off" : "");
            b.textContent = r.label;
            b.dataset.index = String(r.index);
            if (r.disabled) b.setAttribute("aria-disabled", "true");
            if (r.title) b.title = r.title;
            // mousedown: nothing takes the focus off the select; the pick is on the click.
            b.addEventListener("mousedown", (ev) => ev.preventDefault());
            b.addEventListener("click", (ev) => {
                ev.preventDefault(); ev.stopPropagation();
                if (r.disabled) return;
                this._selMenuPick(sel, r.index);
            });
            b.addEventListener("mouseenter", () => this._selMenuHi(items.indexOf(b)));
            menu.append(b);
            items.push(b);
        }
        host.appendChild(menu);

        // Under the select (above it when there is no room), at least as wide, kept inside the viewer.
        const h = host.getBoundingClientRect();
        const s = sel.getBoundingClientRect();
        menu.style.minWidth = `${Math.max(80, Math.round(s.width))}px`;
        const room = Math.max(120, h.height - 16);
        if (menu.scrollHeight > room) { menu.style.maxHeight = `${room}px`; menu.classList.add("scroll"); }
        const m = menu.getBoundingClientRect();
        let top = s.bottom + 2 - h.top;
        if (top + m.height > h.height - 12) {
            const above = s.top - 2 - h.top - m.height;
            top = above >= 4 ? above : Math.max(4, h.height - 12 - m.height);
        }
        let left = s.left - h.left;
        if (left + m.width > h.width - 4) left = Math.max(4, h.width - 4 - m.width);
        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;

        const away = (ev) => {
            const path = ev.composedPath ? ev.composedPath() : [];
            if (path.includes(menu)) return;
            // A press on the select itself is _selMenuPress's (it closes the list).
            if (path.includes(sel)) return;
            this._selMenuClose();
        };
        const gone = () => this._selMenuClose();
        const win = doc.defaultView;
        doc.addEventListener("pointerdown", away, true);
        // The page scrolling under it (not the list itself) or the window changing size closes it.
        const onScroll = (ev) => { if (!(ev.target && menu.contains && menu.contains(ev.target))) gone(); };
        doc.addEventListener("scroll", onScroll, true);
        if (win) { win.addEventListener("resize", gone); win.addEventListener("blur", gone); }
        this._selMenu = {
            sel, menu, items, hi: -1,
            off: () => {
                doc.removeEventListener("pointerdown", away, true);
                doc.removeEventListener("scroll", onScroll, true);
                if (win) { win.removeEventListener("resize", gone); win.removeEventListener("blur", gone); }
            },
        };
        const cur = items.findIndex((b) => b.classList.contains("cur"));
        this._selMenuHi(cur >= 0 ? cur : items.findIndex((b) => !b.classList.contains("off")));
        return menu;
    },

    _selMenuHi(i) {
        const m = this._selMenu;
        if (!m) return;
        m.items.forEach((b, j) => b.classList.toggle("hi", j === i));
        m.hi = i;
        const b = m.items[i];
        if (b && b.scrollIntoView) b.scrollIntoView({ block: "nearest" });
    },

    /** A key while the list is up; true when it was the list's. */
    _selMenuNav(e) {
        const m = this._selMenu;
        const n = m.items.length;
        const step = (from, d) => {
            for (let k = 1; k <= n; k++) {
                const j = (from + d * k + n * k) % n;
                if (!m.items[j].classList.contains("off")) return j;
            }
            return from;
        };
        switch (e.key) {
            case "Escape": case "Tab": this._selMenuClose(); return e.key === "Escape";
            case "ArrowDown": this._selMenuHi(step(m.hi < 0 ? -1 : m.hi, 1)); return true;
            case "ArrowUp": this._selMenuHi(step(m.hi < 0 ? 0 : m.hi, -1)); return true;
            case "Home": this._selMenuHi(step(-1, 1)); return true;
            case "End": this._selMenuHi(step(0, -1)); return true;
            case "Enter": case " ": {
                const b = m.items[m.hi];
                if (b && !b.classList.contains("off")) this._selMenuPick(m.sel, Number(b.dataset.index));
                else this._selMenuClose();
                return true;
            }
            default:
                // A letter goes to the next row starting with it.
                if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    const ch = e.key.toLowerCase();
                    for (let k = 1; k <= n; k++) {
                        const j = (Math.max(m.hi, 0) + k) % n;
                        const b = m.items[j];
                        if (!b.classList.contains("off") && b.textContent.trim().toLowerCase().startsWith(ch)) { this._selMenuHi(j); break; }
                    }
                    return true;
                }
                return false;
        }
    },

    _selMenuPick(sel, index) {
        this._selMenuClose();
        if (sel.selectedIndex !== index) {
            sel.selectedIndex = index;
            sel.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
            sel.dispatchEvent(new Event("change", { bubbles: true }));
        }
        try { sel.focus({ preventScroll: true }); } catch (_) { /* gone */ }
    },

    _selMenuClose() {
        const m = this._selMenu;
        if (!m) return;
        this._selMenu = null;
        m.off();
        m.menu.remove();
    },
};
