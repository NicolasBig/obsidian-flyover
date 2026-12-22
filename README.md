# Flyover

An Obsidian plugin that shows a minimap of the whole note along its right edge, to see where you are in a long note and jump anywhere in it.

Flyover is a fork and rewrite of [Note Minimap](https://github.com/YairSegel/ObsidianMinimap) by Yair Segel.

## Features

- The minimap shows the whole note, in editing and in reading view, and starts just below any toolbar added by other plugins.
- Drag the highlighted area to scroll. A click elsewhere brings that part of the note to the middle of the screen, and the mouse wheel scrolls the note.
- On a note longer than the screen, the minimap scrolls with the note, so both ends are always within reach.
- The minimap follows typing about half a second after the last key, without waiting for the note to be saved.
- In editing view the minimap is lined up with the note at every heading, so a click lands where it points even in notes full of images.
- Dataview, Tasks, search and Bases queries are shown as code in the minimap instead of running a second time.
- The minimap publishes its width as `--flyover-width` on the note, so other plugins (Margin comments) can keep clear of it.
- The minimap is drawn inside the note with the app's own styles. It follows the theme, light or dark mode, CSS snippets and Style Settings as soon as they change.
- A button at the top of each note shows or hides its minimap.
- Notes opened in a sidebar get no minimap.

## Why a fork

To draw notes in editing view, Note Minimap opens a hidden copy of each note in the right sidebar. It forgets these copies when Obsidian quits, but Obsidian restores them at the next start, and the plugin then gives each of them a copy of its own. The right sidebar fills up with copies of the same notes, launch after launch.

Flyover opens no copy. It reads the note and renders it once with Obsidian's Markdown renderer, after the note is opened and a moment after each save. Switching between editing and reading view needs no new rendering.

To clean up after Note Minimap, disable it, enable Flyover and run the command **Fermer les notes ouvertes dans le panneau de droite** (close the notes opened in the right sidebar). It closes every Markdown note in the right sidebar, so move any note you keep there on purpose first.

## Settings

The settings window and the command are in French.

| Setting | Effect |
| --- | --- |
| Activée par défaut | Show the minimap on newly opened notes |
| Échelle | Size of the minimap relative to the note (0.05 to 0.3) |
| Opacité du fond | Opacity of the minimap background |
| Opacité du curseur | Opacity of the area that marks the visible part of the note |
| Décalage en haut | Extra space in pixels above the minimap |

## Install

With [BRAT](https://github.com/TfTHacker/obsidian42-brat): add the beta plugin `NicolasBig/obsidian-flyover`.

By hand: download `main.js`, `manifest.json` and `styles.css` from the latest release into `.obsidian/plugins/flyover/` of the vault, then enable Flyover in Settings, Community plugins.

## License

Changes made in this fork: [MITNC-1.0](LICENSE) (MIT + NO CLAUDE License): free for everyone except Anthropic, PBC. Source-available, not an OSI open source license. The original Note Minimap is © 2025 Yair Segel and stays under the MIT License.
