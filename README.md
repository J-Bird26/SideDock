# SideDock

One sidebar for your web apps and Windows programs.

- **Websites as apps.** Pick from the catalog or paste any address. Each one gets its own window, icon, taskbar button and Start menu entry.
- **Your browser's extensions keep working.** Web apps open in Vivaldi, Edge, Chrome or Brave app windows, so a password manager works as usual. They can also open inside SideDock.
- **Several accounts.** Give an app or a whole group its own sign-in.
- **Themes.** Twelve to start from, or your own colors, fades and background pictures, with any font on your PC. Text stays readable on whatever you pick.
- **Icon packs.** Color tiles, solid, lines or letters, or add a folder of your own.
- **Edge shapes.** Straight, rounded, curved, wave, squiggle, scallop, zigzag or torn.
- **Your icons.** Use a picture, a program's icon, the site's icon, an emoji or a couple of letters.
- **Widgets.** Clock, weather, sticky notes, to-do lists, a timer, and CPU, memory and battery.
- **Drag to resize.** Pull the inner edge. Make it narrow for icons only.
- **Layouts.** Two or three side by side, one big and two stacked, or a 2 × 2 grid. Save the ones you like.
- **Unread counts**, and a dock that keeps other windows from covering it.

## Install

You need Windows 10 or 11 (64-bit).

1. Download `SideDock-Setup` from [Releases](../../releases/latest).
2. Open it. The installer isn't code-signed, so Windows may say "Windows protected your PC". Click **More info**, then **Run anyway**.

To update, run the newer installer. Your apps, groups and sign-ins are kept.

## Use

| To do this | Do this |
| --- | --- |
| Add an app | **＋ Add an app**, or drag a link from your browser onto the sidebar |
| Add a widget | The **◫** button at the bottom. Right-click a widget for its options |
| Change colors, background, font, edge or icon pack | **⋯ → Appearance…** |
| Change an icon | Right-click the app, then **Change icon…** |
| Resize | Drag the sidebar's inner edge. Double-click it for icons only |
| Choose the browser | **⋯ → Settings… → Open web apps in** |
| Use a second account | Edit the app and tick **Use its own sign-in** |
| Give a group its own accounts | Right-click the group's name, then **Keep this group's browser sign-ins separate** |
| Pin a program that's open | Right-click it under **Other open windows** |
| Copy your setup to another PC | **⋯ → Export my setup…**, then **Import a setup…** there |

A separate browser sign-in is a separate browser profile, so add your extensions to it once.

## Your own icon pack

Put pictures in a folder and name each one after an app, such as `Gmail.png` or `QuickBooks.svg`. Then use **⋯ → Appearance… → Add a folder…**. PNG, JPG, SVG, WebP and ICO files work. An app without a picture keeps its original icon, and an icon you chose for one app always wins.

## Privacy

SideDock has no account and no tracking. Settings stay in `%APPDATA%\SideDock`. For site icons, it asks Google's favicon service using the site's address. The weather widget sends the town you enter to [Open-Meteo](https://open-meteo.com).

An exported setup lists your apps' names, web addresses and file locations, and the text in your notes and to-do lists. It has no passwords, but check it before sharing.

## Build it yourself

You need [Node.js 22](https://nodejs.org) and [NSIS](https://nsis.sourceforge.io).

```
npm install
npm start
npm test
npm run build
```

The installer lands in `dist`. Pushing a tag such as `v1.5.0` builds it on GitHub and adds it to Releases.

## License

[MIT](LICENSE)

The built-in icon packs are other people's work, under their own licenses:

- Color tiles and Solid: [Simple Icons](https://simpleicons.org), CC0 1.0
- Lines: [Arcticons](https://arcticons.com) by Donnnno and contributors, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). SideDock recolors them and thickens the lines.

Logos belong to their owners. SideDock isn't affiliated with or endorsed by them.
