# Fotograma

**Fotograma** is a full-stack web application that analyzes videos locally in the browser to detect the sharpest, clearest frames and export them as lossless native-resolution PNG images (individually or bundled in a ZIP archive). It also integrates with the **Google Photos Picker API** so you can import videos directly from your Google Photos library without manually downloading them first.

## Key Features

- **Optical Clarity & Sharpness Analysis**: Evaluates frames locally using a discrete 3×3 **Laplacian variance** operator (focus sharpness), **Sobel gradient energy** (edge contrast & micro-detail), and luminance/exposure balance to filter out motion blur, black fades, and blown-out flashes.
- **Perceptual Scene Deduplication**: Computes a 64-bit difference hash (`dHash`) per frame to cluster repeated/static shots and preserve only the sharpest peak from each distinct moment.
- **Lossless Native-Resolution PNG Export**: Re-captures selected frames at exact native video dimensions (`720p`, `1080p`, `2K`, `4K`, landscape or vertical) with zero downscaling or compression via `canvas.toBlob(..., 'image/png')`. Supports single downloads and batch ZIP export (`JSZip`).
- **Interactive Clarity Curve & 1:1 Inspector**: Visualizes sharpness peaks across the video timeline, lets you inspect actual pixels at `100% (1:1)` zoom, and nudge `±1 frame` (`±0.04s` / `±0.10s`) with live sharpness updates before saving.
- **Google Photos Picker Integration**: Connects via OAuth 2.0 (`photospicker.mediaitems.readonly`) so you can pick videos directly from Google Photos and stream them securely into the analyzer.
- **Automatic Browser Language Detection (i18n)**: Detects `navigator.languages` on the client and `Accept-Language` on OAuth callback pages, with full localization in English (`en`), Spanish (`es`), Portuguese (`pt`), French (`fr`), German (`de`), Italian (`it`), and Japanese (`ja`), falling back to English.

## Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Lucide Icons, JSZip
- **Backend**: Node.js, Express, `cookie-parser`, Vite 8 middleware (dev) / static `dist/` serving (production)
- **Optical Engine**: HTML5 `<video>`, Canvas 2D pixel luminance & convolution kernels (`src/lib/frameAnalyzer.ts`)

## Project Structure

```text
.
├── .env.example                    # Environment variable reference & setup comments
├── HOWTO.md                        # Step-by-step usage, Google Photos setup, and troubleshooting
├── README.md                       # Project overview & architecture
├── index.html                      # HTML entry point & typography imports
├── package.json                    # Scripts and dependencies
├── server.ts                       # Express server, Google Photos OAuth 2.0, Picker API & media proxy
├── server/
│   └── oauthHelpers.ts             # CSRF state store, session store, media URL allowlist, callback HTML
└── src/
    ├── App.tsx                     # Main studio workspace, drag-and-drop, controls & contact sheet
    ├── main.tsx                    # React root wrapped with I18nProvider
    ├── index.css                   # Tailwind v4 theme tokens & darkroom styles
    ├── components/
    │   ├── ClarityTimeline.tsx     # Interactive SVG optical sharpness timeline
    │   ├── FrameLightbox.tsx       # Fullscreen 1:1 native PNG inspector & micro-frame nudger
    │   └── GooglePhotosModal.tsx   # OAuth popup flow, Picker session poller & streamed video importer
    ├── i18n/
    │   ├── I18nContext.tsx         # Browser locale detection, languagechange listener & error mapper
    │   └── translations.ts         # Strongly typed translation dictionaries (en, es, pt, fr, de, it, ja)
    └── lib/
        ├── frameAnalyzer.ts        # Laplacian/Sobel optical scoring, dHash dedup, native PNG & ZIP export
        └── sampleVideo.ts          # Browser-side procedural HD sample video generator
```

## Getting Started

### Prerequisites

- Node.js 20+ (with `npm` or `bun`)

### Installation & Local Development

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create a `.env` file from `.env.example`:

   ```bash
   cp .env.example .env
   ```

3. Start the full-stack development server (Express + Vite on port `3000`):

   ```bash
   npm run dev
   ```

4. Open `http://localhost:3000` in your browser. Local video analysis works immediately without any external API keys.

### Available Scripts

| Command         | Description                                                                 |
| --------------- | --------------------------------------------------------------------------- |
| `npm run dev`   | Runs `tsx server.ts` with Vite middleware on port `3000`                    |
| `npm run build` | Builds the production frontend bundle into `dist/`                          |
| `npm run start` | Serves the production build and Express API routes (`node server.ts`)       |
| `npm run lint`  | Type-checks the entire codebase with `tsc --noEmit`                         |
| `npm run clean` | Removes `dist/` build artifacts                                             |

## Environment Variables

See `.env.example` for full inline documentation:

| Variable                      | Required                 | Description                                                                 |
| ----------------------------- | ------------------------ | --------------------------------------------------------------------------- |
| `APP_URL`                     | Yes (auto in AI Studio)  | Public base URL without trailing slash (e.g. `http://localhost:3000`)       |
| `GOOGLE_PHOTOS_CLIENT_ID`     | For Google Photos only   | Google Cloud OAuth 2.0 Web Client ID                                        |
| `GOOGLE_PHOTOS_CLIENT_SECRET` | For Google Photos only   | Google Cloud OAuth 2.0 Web Client Secret                                    |
| `GEMINI_API_KEY`              | Optional (platform)      | Platform-managed secret placeholder                                         |

## Security & Privacy Architecture

- **100% Local Frame Analysis**: Local video files are decoded via `URL.createObjectURL` strictly inside the browser. No video frames or extracted PNGs are ever uploaded to a server.
- **Server-Side OAuth Tokens**: Google Photos OAuth secrets, access tokens, and refresh tokens are kept exclusively on the server and referenced by an `HttpOnly; Secure; SameSite=None` session cookie.
- **CSRF & Origin Protection**: OAuth login uses a single-use `state` bound to a browser cookie (`oauth_state_nonce`) verified in constant time (`crypto.timingSafeEqual`). All cookie-authenticated state-changing routes verify an exact `Origin` header match against `APP_URL`.
- **Session-Scoped Media Proxy**: The browser never sends arbitrary URLs to `/api/photos/media/:itemId`. The server looks up Google Photos `baseUrl` values strictly from the authenticated user's own session cache and verifies `https://*.googleusercontent.com` before attaching the Bearer token.

## Further Reading

See **[HOWTO.md](./HOWTO.md)** for step-by-step usage guides, Google Photos Picker API configuration, adding new UI languages, and troubleshooting.
