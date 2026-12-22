# Todo

A minimal todo list Chrome extension with deadlines, details, link cards, an archive, and light and dark mode.

![Todo popup in light and dark mode](docs/screenshot.png)

Link cards fetch page titles and icons without cookies, which is why the extension asks for access to all sites.

## Install

Open `chrome://extensions`, turn on Developer mode, click "Load unpacked" and select this folder.

## Keyboard

`Alt+T` opens the popup. Arrow keys move between tabs, the input and items. On an item:

| Key     | Action       |
| ------- | ------------ |
| `Enter` | Edit title   |
| `->`    | Edit details |
| `A`     | Archive      |
| `D`     | Delete       |
