# Applestrudel · Brand kit

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./wordmark/applestrudel-on-dark.svg">
  <img src="./wordmark/applestrudel-on-light.svg" width="360" alt="Applestrudel">
</picture>

Download [Brand-kit.html](./Brand-kit.html) and open it in a browser to compare and save individual assets offline. No font installation or network connection is needed.

[Logos](./mark/) · [PNG sizes](./png/) · [Monochrome](./mono/) · [Wordmarks](./wordmark/) · [GitHub](./github/) · [Web and app](./web/) · [Node-RED](./node-red/)

## Choose the right file

| Use | Artwork |
| --- | --- |
| Scalable original | `mark/applestrudel.svg` — the four paths from the sign-in page |
| Browser tab or tiny toolbar icon | `mark/applestrudel-mini.svg` or `png/applestrudel-16.png` — wider gaps in the swirl, a stronger stem and a larger silhouette |
| Other transparent icons | `png/` — square PNGs, 16 through 1024 px; the 16, 20 and 24 px files use the mini drawing |
| One colour | `mark/applestrudel-ink.svg` or `mark/applestrudel-white.svg`; PNGs in `mono/`. The swirl is transparent. |
| README, website, documentation | `wordmark/` — `on-light` has dark text; `on-dark` has light text. SVG outlines or transparent PNGs at 240, 480, 960 and 1440 px wide. |
| GitHub social preview | `github/social-preview-light.png` or `github/social-preview-dark.png`, both 1280 × 640. The corresponding SVGs are the vector sources. |
| Project avatar | `github/avatar-light.png` or `github/avatar-dark.png`, 512 × 512 with room for a circular crop |
| Website and app | `web/favicon.svg`, `web/favicon.ico` (16, 24, 32, 48, 64, 128 and 256 px), `web/apple-touch-icon.png` (180 px), `web/app-icon-192.png`, `web/app-icon-512.png` |
| Node-RED palette | `node-red/applestrudel-node.svg`, a white mark on transparency, or its 40 × 60, 80 × 120 and 160 × 240 PNGs. The built-in vertical space is intentional. |

**All transparent colour PNGs:** 16, 20, 24, 28, 32, 40, 48, 64, 72, 80, 96, 120, 128, 144, 152, 167, 180, 192, 256, 384, 512 and 1024 px.

## Example for a GitHub README

With the `wordmark` folder next to the README, the following uses the appropriate lettering for the viewer's colour preference:

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./wordmark/applestrudel-on-dark.svg">
  <img src="./wordmark/applestrudel-on-light.svg" width="360" alt="Applestrudel">
</picture>
```

## Artwork notes

Preserve the aspect ratio and leave clear space around the leaf and the sides of the apple. Use the transparent mark when the surface already supplies a background. For a solid tile or circular crop, start with the padded versions instead. The confirmation tick belongs to the sign-in illustration, not to the logo.

Apple `#DE4B37` · Leaf `#569768` · Stem `#986443` · Swirl `#FFF8DB` · Ink `#302523` · Paper `#FFFEFA`.

The lettering is outlined from DejaVu Sans. No font binaries are included. Node-RED dimensions follow [Node appearance: Custom icon](https://nodered.org/docs/creating-nodes/appearance#custom-icon).
