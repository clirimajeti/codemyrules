# codemyrules — logo kit

Mark: "snap to pattern" (one gold square snapping back into the grid).
Wordmark: code[my]rules. All text is converted to outlines, so no fonts are needed.

## Files

| File | Use |
|---|---|
| svg/logo-dark-bg.svg, png/logo-dark-bg.png | Horizontal logo for dark backgrounds |
| svg/logo-light-bg.svg, png/logo-light-bg.png | Horizontal logo for light backgrounds |
| svg/icon-dark-bg.svg / svg/icon-light-bg.svg | Mark only, transparent background |
| svg/app-icon.svg, png/app-icon-512.png | Mark on dark rounded tile (avatar, app icon) |
| png/apple-touch-icon.png | 180×180 iOS home-screen icon |
| svg/favicon.svg, png/favicon-16/32.png, png/favicon.ico | Favicons (2×2 grid for small sizes) |
| svg/banner.svg, png/banner.png | 1280×320 README header |
| svg/social-preview.svg, png/social-preview.png | 1280×640 GitHub social preview (Settings → Social preview) |

## README header (switches with GitHub light/dark mode)

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo/svg/logo-dark-bg.svg">
  <img alt="codemyrules" src="assets/logo/svg/logo-light-bg.svg" width="420">
</picture>
```

Or use the full banner: `![codemyrules](assets/logo/png/banner.png)`

## Colors

| Name | Hex |
|---|---|
| Gold | #F5B83D (on light: #D9951A, text #A86A06) |
| Ink | #0C0F14 |
| Paper | #E9ECF2 |
| Slate | #8A93A6 |

Fonts: Space Grotesk (wordmark), JetBrains Mono (labels). Both are free (SIL OFL).
