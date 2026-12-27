/*
 * PortraitLayout — local Vencord user plugin.
 * No patches or access to message contents. Opens the native profile modal.
 * Uses Discord's existing DOM and restores it on stop.
 */
import "./style.css";
import definePlugin from "@utils/types";
import { openUserProfile } from "@utils/discord";
import { SelectedChannelStore, SettingsRouter, UserStore } from "@webpack/common";

type View = "channels" | "chat" | "members";
type Roles = Map<HTMLElement, Set<string>>;

const ROLE = "data-vc-portrait";
const MODE = "data-vc-portrait-view";
const ORIENTATION = "data-vc-portrait-servers";
const DM = "data-vc-portrait-dm";
const ACCOUNT = "data-vc-portrait-account";
const FOLDER = "data-vc-portrait-folder";
const names: Record<View, string> = {
    channels: "Channels",
    chat: "Chat",
    members: "Members"
};

function selector(name: string) {
    // Discord puts the hash on either end. Pick a lane, pls.
    return `[class^="${name}_"],[class*=" ${name}_"],[class$="-${name}"],[class*="-${name} "]`;
}
function find(parent: ParentNode, name: string) {
    return parent.querySelector<HTMLElement>(selector(name));
}
function directChild(parent: HTMLElement, child: HTMLElement | null): HTMLElement | null {
    if (!child || !parent.contains(child) || child === parent) return null;
    let node = child;
    while (node.parentElement && node.parentElement !== parent) node = node.parentElement;
    return node.parentElement === parent ? node : null;
}
function commonAncestor(a: HTMLElement, b: HTMLElement): HTMLElement | null {
    let node: HTMLElement | null = a;
    while (node && !node.contains(b)) node = node.parentElement;
    return node;
}
function add(roles: Roles, node: HTMLElement | null, role: string) {
    if (!node) return;
    if (!roles.has(node)) roles.set(node, new Set());
    roles.get(node)!.add(role);
}

interface Layout {
    root: HTMLElement;
    sidebar: HTMLElement;
    guilds: HTMLElement;
    guildSlot: HTMLElement;
    channels: HTMLElement;
    channelSlot: HTMLElement;
    panels: HTMLElement;
    panelSlot: HTMLElement;
    page: HTMLElement;
}

let layout: Layout | null = null;
let view: View = "chat";
let marked = new Map<HTMLElement, Set<string>>();
let nav: HTMLElement | null = null;
const buttons = new Map<View, HTMLButtonElement>();
let status: HTMLElement | null = null;
let observer: MutationObserver | undefined;
let frame = 0;
let pending: number | undefined;
let pendingUntil = 0;
let currentGuilds: HTMLElement | null = null;
let orientation: "horizontal" | "vertical" = "horizontal";
let started = false;
let dmSpace = false;
let controlsOpen = false;
let profileSlot: HTMLElement | null = null;
let profileButton: HTMLButtonElement | null = null;
let avatarImage: HTMLImageElement | null = null;
let settingsSlot: HTMLElement | null = null;
let settingsButton: HTMLButtonElement | null = null;
let profileError = false;
let settingsError = false;
let folderExpanded = false;
let folderSlot: HTMLElement | null = null;
let folderButton: HTMLButtonElement | null = null;
let folderAvatar: HTMLImageElement | null = null;

// Only the DM/Home area uses the two-tab layout, including group DMs.
function isDmSpace(channels: HTMLElement) {
    return /^\/channels\/@me(?:\/|$)/.test(window.location.pathname)
        || Boolean(find(channels, "privateChannels")) && !/^\/channels\/\d+(?:\/|$)/.test(window.location.pathname);
}

function toggleControls() {
    controlsOpen = !controlsOpen;
    schedule();
}

function removeProfileEntry() {
    folderSlot?.remove();
    folderSlot = null;
    folderButton = null;
    folderAvatar = null;
    profileSlot?.remove();
    profileSlot = null;
    profileButton = null;
    avatarImage = null;
    settingsSlot?.remove();
    settingsSlot = null;
    settingsButton = null;
}

function openSettings() {
    // The gear still takes clicks while invisible. Stealth build goes hard.
    const nativeSettings = layout?.panels.querySelector<HTMLElement>(
        'button[aria-label="User Settings"],[role="button"][aria-label="User Settings"],button[aria-label="Benutzereinstellungen"],[role="button"][aria-label="Benutzereinstellungen"],button[title="User Settings"]'
    );
    try {
        if (nativeSettings) {
            nativeSettings.click();
            return;
        }
        // Fall back to the same settings router exposed by Vencord.
        SettingsRouter.openUserSettings("account_panel");
    } catch (error) {
        console.warn("[PortraitLayout] Could not open settings", error);
        settingsError = true;
        controlsOpen = true;
        setStatus("Open Settings using the restored native account panel.");
        schedule();
    }
}

function installAccountControlShortcut(button: HTMLButtonElement) {
    button.addEventListener("contextmenu", event => {
        event.preventDefault();
        toggleControls();
    });
    button.addEventListener("keydown", event => {
        if (event.shiftKey && (event.key === "Enter" || event.key === "F10")) {
            event.preventDefault();
            toggleControls();
        }
    });
}

function openMyProfile() {
    const user = UserStore.getCurrentUser();
    if (!user?.id) {
        controlsOpen = true;
        setStatus("Profile unavailable. Use the account controls.");
        schedule();
        return;
    }
    // This is the native FULL profile dialog, not the small status popout.
    Promise.resolve().then(() => openUserProfile(user.id)).catch(err => {
        console.warn("[PortraitLayout] Could not open your profile", err);
        profileError = true;
        controlsOpen = true;
        setStatus("Profile could not open. Use the account controls.");
        schedule();
    });
}

function toggleFolder() {
    folderExpanded = !folderExpanded;
    schedule();
}

function createFolderHeader(homeSlot: HTMLElement) {
    if (folderSlot && folderButton && folderAvatar) return;
    folderSlot = document.createElement(homeSlot.tagName === "LI" ? "li" : "div");
    folderButton = document.createElement("button");
    folderButton.type = "button";
    folderButton.className = "vc-portrait-folder-button";
    folderButton.setAttribute("aria-label", "Account folder");
    folderButton.setAttribute("aria-expanded", "false");
    // Match the usual miniature 2×2 preview and the folder glyph used by an
    // open folder. Keep all interactive items in their original DOM branches.
    folderButton.innerHTML = '<span class="vc-portrait-folder-preview" aria-hidden="true"><span class="vc-portrait-folder-mini vc-portrait-folder-mini-home"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 5h16v11H9l-5 4V5Z"/></svg></span><img class="vc-portrait-folder-mini-avatar" alt=""><span class="vc-portrait-folder-mini vc-portrait-folder-mini-settings"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="6.5"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2"/></svg></span></span><svg class="vc-portrait-folder-glyph" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M3 10.5 12 3l9 7.5V21h-6v-7H9v7H3z"/></svg>';    folderAvatar = folderButton.querySelector<HTMLImageElement>(".vc-portrait-folder-mini-avatar");
    folderButton.addEventListener("click", toggleFolder);
    folderButton.addEventListener("contextmenu", event => {
        event.preventDefault();
        toggleControls();
    });
    folderSlot.append(folderButton);
}

function sampleNativeFolder(next: Layout) {
    if (!folderButton) return;
    // Inherit the actual guild-folder footprint and neutral appearance when
    // a real folder exists. No guild data, folder IDs or server settings
    // are altered: this is an entirely local visual account folder.
    const native = find(next.guilds, "folderButton") ?? find(next.guilds, "folderPreviewWrapper");
    if (native) {
        const rect = native.getBoundingClientRect();
        const size = Math.min(rect.width, rect.height);
        if (size >= 24 && size <= 80) folderButton.style.setProperty("--portrait-native-folder-size", size + "px");
        const style = getComputedStyle(native);
        const bg = style.backgroundColor;
        if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
            folderButton.style.setProperty("--portrait-native-folder-bg", bg);
        }
        if (style.borderRadius && style.borderRadius !== "0px")
            folderButton.style.setProperty("--portrait-native-folder-radius", style.borderRadius);
    }
    const group = find(next.guilds, "folderGroupBackground") ?? find(next.guilds, "expandedFolderBackground");
    if (group) {
        const bg = getComputedStyle(group).backgroundColor;
        if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
            next.root.style.setProperty("--portrait-native-group-bg", bg);
        }
    }
}

function updateAccountGroup(next: Layout, roles: Roles) {
    // Leave Home where React put it or the next render gets spicy.
    const home = next.guilds.querySelector<HTMLElement>(
        '[data-list-item-id="guildsnav___home"],[data-list-item-id="guildsnav___@me"],a[href="/channels/@me"],[aria-label="Direct Messages"],[aria-label="Direktnachrichten"]'
    );
    const homeSlot = home?.closest<HTMLElement>(selector("listItem"));
    let user: ReturnType<typeof UserStore.getCurrentUser> | undefined;
    try {
        user = UserStore.getCurrentUser();
    } catch {
        removeProfileEntry();
        return false;
    }
    if (!home || !homeSlot || !next.guilds.contains(homeSlot) || !homeSlot.parentElement || !user?.id) {
        removeProfileEntry();
        return false;
    }

    // Prefer the live account avatar. The User model is a fallback if the
    // bottom panel uses different CSS-module names.
    const accountAvatar = find(next.panels, "avatarWrapper");
    const nativeImg = accountAvatar?.querySelector<HTMLImageElement>("img");
    let avatarUrl = nativeImg?.getAttribute("src") || nativeImg?.currentSrc || "";
    if (!avatarUrl) {
        try {
            avatarUrl = user.getAvatarURL(undefined, 80, false);
        } catch {
            removeProfileEntry();
            return false;
        }
    }
    if (!avatarUrl) {
        removeProfileEntry();
        return false;
    }

    if (!profileSlot || !profileButton || !avatarImage) {
        profileSlot = document.createElement(homeSlot.tagName === "LI" ? "li" : "div");
        profileButton = document.createElement("button");
        profileButton.type = "button";
        profileButton.className = "vc-portrait-profile-button";
        profileButton.title = "My profile — right click or Shift+Enter for account controls";
        profileButton.setAttribute("aria-label", "Open my full profile");
        profileButton.addEventListener("click", openMyProfile);
        installAccountControlShortcut(profileButton);
        avatarImage = document.createElement("img");
        avatarImage.alt = "";
        avatarImage.draggable = false;
        profileButton.append(avatarImage);
        profileSlot.append(profileButton);
    }
    if (!settingsSlot || !settingsButton) {
        settingsSlot = document.createElement(homeSlot.tagName === "LI" ? "li" : "div");
        settingsButton = document.createElement("button");
        settingsButton.type = "button";
        settingsButton.className = "vc-portrait-settings-button";
        settingsButton.title = "User Settings — right click or Shift+Enter for account and voice controls";
        settingsButton.setAttribute("aria-label", "Open User Settings");
        settingsButton.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.8v2.4m0 13.6v2.4M2.8 12h2.4m13.6 0h2.4M5.5 5.5l1.7 1.7m9.6 9.6 1.7 1.7M18.5 5.5l-1.7 1.7m-9.6 9.6-1.7 1.7"/><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.7"/></svg>';
        settingsButton.addEventListener("click", openSettings);
        installAccountControlShortcut(settingsButton);
        settingsSlot.append(settingsButton);
    }

    createFolderHeader(homeSlot);
    if (!folderSlot || !folderButton || !folderAvatar) {
        removeProfileEntry();
        return false;
    }
    const folderClass = homeSlot.className + " vc-portrait-folder-slot";
    if (folderSlot.className !== folderClass) folderSlot.className = folderClass;
    if (folderSlot.nextElementSibling !== homeSlot) homeSlot.before(folderSlot);
    if (folderAvatar.getAttribute("src") !== avatarUrl) folderAvatar.src = avatarUrl;
    folderButton.setAttribute("aria-expanded", String(folderExpanded));
    folderButton.title = folderExpanded ? "Collapse account folder" : "Expand account folder";
    add(roles, folderSlot, "account-folder-toggle");
    sampleNativeFolder(next);
    const slotClass = homeSlot.className + " vc-portrait-profile-slot";
    if (profileSlot.className !== slotClass) profileSlot.className = slotClass;
    const settingsClass = homeSlot.className + " vc-portrait-settings-slot";
    if (settingsSlot.className !== settingsClass) settingsSlot.className = settingsClass;
    // Keep the three consecutive actions behind the folder header. They
    // remain mounted when collapsed and reuse the real Home action.
    if (profileSlot.previousElementSibling !== homeSlot) homeSlot.after(profileSlot);
    if (settingsSlot.previousElementSibling !== profileSlot) profileSlot.after(settingsSlot);
    if (avatarImage.getAttribute("src") !== avatarUrl) avatarImage.src = avatarUrl;
    add(roles, homeSlot, "account-group-start");
    add(roles, profileSlot, "account-group-middle");
    add(roles, settingsSlot, "account-group-end");

    // Measure the clickable Home tile, not its smaller Discord logo.
    const size = home.getBoundingClientRect();
    const px = Math.min(size.width, size.height);
    if (px >= 20 && px <= 100) {
        profileButton.style.setProperty("--portrait-icon-size", px + "px");
        settingsButton.style.setProperty("--portrait-icon-size", px + "px");
    }
    // Undo HSL's rotation so your pfp isn't lying down mid-call.
    let turn = 0;
    for (let node: HTMLElement | null = profileButton; node && next.guilds.contains(node); node = node.parentElement) {
        const transform = getComputedStyle(node).transform;
        if (transform && transform !== "none") {
            try {
                const matrix = new DOMMatrixReadOnly(transform);
                turn += Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
            } catch { /* a non-2D transform can be left alone */ }
        }
    }
    avatarImage.style.setProperty("--portrait-avatar-turn", -turn + "deg");
    settingsButton.style.setProperty("--portrait-avatar-turn", -turn + "deg");
    // The preview header has the same parent rotation as these list items.
    folderButton.style.setProperty("--portrait-avatar-turn", -turn + "deg");
    return true;
}

function hasActiveVoice() {
    // Keeping the native panel visible while connected lets the user monitor
    // and change mic / deafen / disconnect state at all times.
    try {
        return Boolean(SelectedChannelStore.getVoiceChannelId());
    } catch {
        // Store went AFK. Keep mute within reach.
        return true;
    }
}


function locate(): Layout | null {
    // Prefer the actual app sidebar with distinct existing components.
    for (const sidebar of document.querySelectorAll<HTMLElement>(selector("sidebar"))) {
        const channels = find(sidebar, "sidebarList");
        const guilds = find(sidebar, "guilds");
        const panels = find(sidebar, "panels");
        const root = sidebar.parentElement;
        if (!root || !channels || !guilds || !panels) continue;

        const channelSlot = directChild(sidebar, channels);
        const guildSlot = directChild(sidebar, guilds);
        const panelSlot = directChild(sidebar, panels);
        if (!channelSlot || !guildSlot || !panelSlot || new Set([channelSlot, guildSlot, panelSlot]).size !== 3) continue;

        // Discord's chat, Friends page, forum, etc. are the sidebar's siblings.
        const candidates = Array.from(root.children).filter((node): node is HTMLElement =>
            node instanceof HTMLElement && node !== sidebar && node !== nav &&
            !node.matches(selector("sidebarResizeHandle")) &&
            node.tagName !== "SCRIPT" && node.tagName !== "STYLE"
        );
        const page = candidates.find(node => node.matches(selector("chat")) || !!find(node, "chatContent"))
            ?? (candidates.length === 1 ? candidates[0] : null);
        if (!page) continue;
        return { root, sidebar, channels, channelSlot, guilds, guildSlot, panels, panelSlot, page };
    }
    return null;
}

function applyRoles(next: Roles) {
    for (const node of marked.keys()) if (!next.has(node)) node.removeAttribute(ROLE);
    for (const [node, roles] of next) {
        const value = Array.from(roles).join(" ");
        if (node.getAttribute(ROLE) !== value) node.setAttribute(ROLE, value);
    }
    marked = next;
}

function measureGuilds(guilds: HTMLElement) {
    const rect = guilds.getBoundingClientRect();
    // HSL usually rotates or repositions the native nav. Do not change its
    // icons or transforms. If HSL isn't active, retain a permanent left rail.
    orientation = rect.width > rect.height * 1.15 && rect.width > 100
        ? "horizontal" : "vertical";
}

function memberToggle(page: HTMLElement): HTMLElement | null {
    const header = find(page, "title") ?? page;
    const toolbar = find(header, "toolbar") ?? find(page, "toolbar") ?? header;
    const labels = /(?:member\s*list|mitgliederliste|liste des membres|lista de miembros|lista dei membri)/i;
    const controls = toolbar.querySelectorAll<HTMLElement>('button,[role="button"],[aria-label],[title]');
    return Array.from(controls).find(node => labels.test(
        [node.getAttribute("aria-label"), node.getAttribute("title"), node.getAttribute("data-tooltip")].filter(Boolean).join(" ")
    )) ?? null;
}

function setStatus(message = "") {
    if (status && status.textContent !== message) status.textContent = message;
}
function cancelPending() {
    if (pending !== undefined) window.clearTimeout(pending);
    pending = undefined;
    pendingUntil = 0;
}
function select(next: View) {
    if (next === "members" && dmSpace) next = "chat";
    cancelPending();
    setStatus();
    if (next === "members" && layout && !find(layout.page, "membersWrap")) {
        const toggle = memberToggle(layout.page);
        if (!toggle) {
            view = "chat";
            setStatus("Open Discord’s member-list button in the chat header first.");
            schedule();
            return;
        }
        // Stay in Chat until the member list actually spawns.
        view = "chat";
        pendingUntil = Date.now() + 1800;
        toggle.click();
        setStatus("Opening members…");
        pending = window.setTimeout(() => {
            pending = undefined;
            pendingUntil = 0;
            setStatus("Member list unavailable here. You can return to Chat.");
            schedule();
        }, 1800);
        schedule();
        return;
    }
    view = next;
    schedule();
}

function createNav() {
    if (nav) return nav;
    nav = document.createElement("nav");
    nav.className = "vc-portrait-tabs";
    nav.setAttribute("aria-label", "Portrait layout navigation");
    for (const key of ["channels", "chat", "members"] as const) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "vc-portrait-tab";
        button.textContent = names[key];
        button.setAttribute("aria-pressed", "false");
        button.addEventListener("click", () => select(key));
        buttons.set(key, button);
        nav.append(button);
    }
    status = document.createElement("span");
    status.className = "vc-portrait-status";
    status.setAttribute("role", "status");
    nav.append(status);
    return nav;
}

function resetLayout() {
    if (layout) {
        layout.root.removeAttribute(MODE);
        layout.root.removeAttribute(ORIENTATION);
        layout.root.removeAttribute(DM);
        layout.root.removeAttribute(ACCOUNT);
        layout.root.removeAttribute(FOLDER);
        layout.root.style.removeProperty("--portrait-native-group-bg");
    }
    removeProfileEntry();
    applyRoles(new Map());
    nav?.remove();
    layout = null;
    currentGuilds = null;
    dmSpace = false;
    controlsOpen = false;
}

function sync() {
    frame = 0;
    if (!started) return;
    const next = locate();
    if (!next) {
        if (layout) resetLayout();
        cancelPending();
        view = "chat";
        return;
    }
    if (layout && layout.root !== next.root) {
        resetLayout();
        view = "chat";
        cancelPending();
    }
    if (currentGuilds !== next.guilds) {
        measureGuilds(next.guilds);
        currentGuilds = next.guilds;
    }
    layout = next;
    const { root, sidebar, guildSlot, channelSlot, panelSlot, page } = next;
    const bar = createNav();
    if (bar.parentElement !== root) root.prepend(bar);
    const inDm = isDmSpace(next.channels);
    if (dmSpace !== inDm) {
        dmSpace = inDm;
        cancelPending();
        setStatus();
        if (view === "members") view = "chat";
    }

    const roles: Roles = new Map();
    add(roles, root, "root");
    add(roles, sidebar, "sidebar");
    add(roles, guildSlot, "guild-slot");
    add(roles, channelSlot, "channel-slot");
    add(roles, next.channels, "channel-list");
    add(roles, panelSlot, "panel-slot");
    add(roles, next.panels, "user-panel");
    add(roles, page, "page");
    add(roles, bar, "tabs");

    const accountGroupMounted = updateAccountGroup(next, roles);
    if (accountGroupMounted) {
        const folderMode = folderExpanded ? "expanded" : "collapsed";
        if (root.getAttribute(FOLDER) !== folderMode) root.setAttribute(FOLDER, folderMode);
    } else {
        root.removeAttribute(FOLDER);
    }
    // Previous versions needed to recognize the avatar wrapper before hiding
    // the footer. This broke on newer Discord markup. Once both replacements
    // are mounted, collapse the whole footer when idle, regardless of hashes.
    // The right-click/Shift+Enter shortcut restores all native controls.
    const compactAccount = accountGroupMounted && !profileError && !settingsError;
    const voiceConnection = find(next.panels, "connection");
    const voicePanelVisible = !!voiceConnection && !voiceConnection.hidden &&
        getComputedStyle(voiceConnection).display !== "none" && voiceConnection.getBoundingClientRect().height > 0;
    const voiceActive = hasActiveVoice() || voicePanelVisible;
    const accountMode = !compactAccount ? "normal"
        : controlsOpen ? "expanded" : voiceActive ? "voice" : "collapsed";
    // Label the real private channel list, including its scroller, for the
    // full-width DM layout. Retain all native row click handlers.
    if (dmSpace) {
        const privateList = next.channels.matches(selector("privateChannels"))
            ? next.channels : find(next.channels, "privateChannels");
        add(roles, privateList, "dm-list");
        if (privateList) add(roles, find(privateList, "scroller"), "dm-scroll");
    }
    if (root.getAttribute(ACCOUNT) !== accountMode) root.setAttribute(ACCOUNT, accountMode);
    if (root.getAttribute(DM) !== String(dmSpace)) root.setAttribute(DM, String(dmSpace));
    // Suppress only the obsolete sidebar resize handle.
    for (const node of root.querySelectorAll<HTMLElement>(selector("sidebarResizeHandle"))) {
        if (node.parentElement === root || sidebar.contains(node)) add(roles, node, "resize");
    }

    // No special Members page in DM space. Native group-DM controls remain
    // usable, including any native participant list.
    const wrap = dmSpace ? null : find(page, "membersWrap");
    const chat = find(page, "chatContent");
    if (wrap) {
        const split = chat ? commonAncestor(chat, wrap) : null;
        const memberHost = split && split !== wrap ? directChild(split, wrap) ?? wrap : wrap;
        add(roles, memberHost, "member-host");
        add(roles, wrap, "member-list");
        add(roles, find(wrap, "members"), "member-scroll");

        // For Members, keep the native list and only its ancestor chain;
        // every sibling at each level is hidden, without reparenting React nodes.
        let node: HTMLElement = wrap;
        while (node !== page && node.parentElement && page.contains(node.parentElement)) {
            const parent: HTMLElement = node.parentElement;
            add(roles, parent, "member-path");
            for (const sibling of parent.children)
                if (sibling instanceof HTMLElement && sibling !== node)
                    add(roles, sibling, "member-other");
            node = parent;
        }
        if (pendingUntil) {
            cancelPending();
            setStatus();
            view = "members";
        }
    } else if (view === "members") {
        view = "chat";
    }

    applyRoles(roles);
    if (root.getAttribute(ORIENTATION) !== orientation) root.setAttribute(ORIENTATION, orientation);
    if (root.getAttribute(MODE) !== view) root.setAttribute(MODE, view);
    for (const [key, button] of buttons) {
        const selected = key === view ? "true" : "false";
        if (button.getAttribute("aria-pressed") !== selected) button.setAttribute("aria-pressed", selected);
        button.hidden = dmSpace && key === "members";
        const label = key === "channels" && dmSpace ? "DM list" : names[key];
        if (button.textContent !== label) button.textContent = label;
        // Leave the Members tab actionable in servers only.
        button.title = key === "members" && !wrap && !memberToggle(page)
            ? "Member list may be unavailable on this page" : label;
    }
}

function schedule() {
    // One sync per frame. The DOM can stop spam pinging us.
    if (started && !frame) frame = requestAnimationFrame(sync);
}

function onClick(event: MouseEvent) {
    if (!layout || view !== "channels" || event.button !== 0 ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const target = event.target;
    if (!(target instanceof Element) || !layout.channels.contains(target)) return;
    // Open chat after a normal channel / DM click, not when expanding a category
    // or using channel settings.
    const link = target.closest('a[href^="/channels/"],[data-list-item-id^="channels___"],[data-list-item-id^="private-channels___"]');
    if (!link || target.closest('button,[role="button"][aria-label]') && !link.matches('[role="button"]')) return;
    select("chat");
}
function onKey(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.defaultPrevented ||
        document.querySelector('[role="dialog"],[role="menu"]')) return;
    if (controlsOpen) {
        controlsOpen = false;
        schedule();
    } else if (view !== "chat") select("chat");
}
function onResize() {
    // Resolve HSL on the next layout pass only if the previous measurement
    // was made before the server list obtained a usable size.
    if (currentGuilds && !currentGuilds.getBoundingClientRect().width) currentGuilds = null;
    schedule();
}

export default definePlugin({
    name: "PortraitLayout",
    description: "Portrait single-panel layout with full-width DMs and a collapsible account folder.",
    authors: [{ name: "Local user plugin", id: 0n }],
    start() {
        started = true;
        view = "chat";
        dmSpace = false;
        controlsOpen = false;
        profileError = false;
        settingsError = false;
        folderExpanded = false;
        observer = new MutationObserver(records => {
            if (records.some(record => !nav?.contains(record.target))) schedule();
        });
        observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["class", "aria-label"]
        });
        document.addEventListener("click", onClick);
        document.addEventListener("keydown", onKey);
        window.addEventListener("resize", onResize);
        window.addEventListener("popstate", schedule);
        SelectedChannelStore.addChangeListener(schedule);
        UserStore.addChangeListener(schedule);
        schedule();
    },
    stop() {
        started = false;
        observer?.disconnect();
        observer = undefined;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        cancelPending();
        document.removeEventListener("click", onClick);
        document.removeEventListener("keydown", onKey);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("popstate", schedule);
        SelectedChannelStore.removeChangeListener(schedule);
        UserStore.removeChangeListener(schedule);
        resetLayout();
        nav = null;
        buttons.clear();
        status = null;
    }
});
