# PortraitLayout

A Vencord plugin for narrow Discord windows and portrait monitors. Switch between **Channels**, **Chat**, and **Members** one panel at a time. In DMs, you get a full-width **DM list** and **Chat**.

## Install on Discord desktop

Custom plugins require a [Vencord source build](https://docs.vencord.dev/installing/). Install Git, Node.js 22 or newer, and pnpm first.

**Already building Vencord from source?** Open a terminal in your Vencord folder and skip to step 2.

### 1. Get Vencord

```sh
git clone https://github.com/Vendicated/Vencord.git
cd Vencord
pnpm install --frozen-lockfile
```

### 2. Add PortraitLayout and build

Run these commands from the Vencord folder. Git creates the plugin directory for you.

```sh
git clone https://github.com/tovitass/portraitLayout.git src/userplugins/portraitLayout
pnpm build --dev
```

### 3. Enable the plugin

Fully quit Discord, including the tray icon. If this is your first time installing this source build, run the following command and select your Discord installation.

```sh
pnpm inject
```

Reopen Discord, go to **User Settings → Vencord → Plugins**, search for **PortraitLayout**, and enable it. The layout stays active at any window width until you disable it.

## Controls

- Click a channel or DM to jump back to **Chat**. Press **Esc** to close the account controls or return to chat.
- Click the house at the top of the server list to reveal Home, your profile, and settings.
- Right-click the house, avatar, or gear to toggle the account panel. With the avatar or gear focused, **Shift+Enter** works too. Voice controls stay visible during calls.
- If **Members** can't find the list, open Discord's member list from the chat header and try again.

The standard vertical server list works out of the box. If you use HorizontalServerList, keep it in QuickCSS.

## Update

From the Vencord folder, pull the latest plugin changes and rebuild. Then fully restart Discord.

```sh
git -C src/userplugins/portraitLayout pull --ff-only
pnpm build --dev
```

To uninstall, disable PortraitLayout, remove the `src/userplugins/portraitLayout` folder, rebuild with `pnpm build --dev`, and restart Discord.
