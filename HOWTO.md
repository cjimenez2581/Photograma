# Fotograma — How-To Guide

This guide walks through extracting ultra-sharp PNG frames from local videos, connecting the **Google Photos Picker API**, adding new languages, and resolving common issues.

---

## 1. Extract Lossless PNG Frames from a Local Video

1. **Load a video**:
   - Drag and drop any browser-compatible video (`MP4`, `MOV`, `WebM`, `MKV`, `M4V`) anywhere onto the window, or click **Select video file**.
   - To test the clarity analyzer without choosing a file, click **Sample video** to generate a short local 1280×720 HD test reel containing sharp scenes, motion-blur sweeps, and dark transitions.
2. **Choose analysis parameters**:
   - **Sampling density**:
     - *Fast* (~1 fps): Recommended for long recordings.
     - *Balanced* (~2.5 fps): Best default trade-off between speed and precision.
     - *Precision* (up to 5 fps): Best for fast action where only a brief moment is in sharp focus.
   - **Duplicate shot filter**:
     - *Strict* / *Balanced*: Clusters visually similar frames using perceptual hashing (`dHash`) and keeps only the single sharpest peak from each shot.
     - *Off*: Keeps all top-ranked frames even if consecutive shots look similar.
   - **Time range (optional)**: Enter **Start** and **End** times in seconds if you only want to scan a specific clip of a longer video.
3. **Run the scan**:
   - Click **Analyze video clarity**. Once finished, the **Optical clarity curve** appears below the video player with amber markers highlighting the sharpest peaks. Click any point on the curve to jump directly to that timestamp.
4. **Inspect at 1:1 & fine-tune the exact moment**:
   - Click any thumbnail or its **1:1** button to open the fullscreen inspector.
   - Toggle **Zoom 100% (1:1)** to inspect true native pixels before downloading.
   - Use **-0.10s / -1 frame / +1 frame / +0.10s** to nudge the timestamp and watch the Laplacian variance and clarity score recalculate live. Click **Save adjustment** to lock in the improved frame.
5. **Export lossless PNGs**:
   - Click **PNG** on any card for an immediate native-resolution PNG download.
   - Or check multiple frames and click **Download N PNGs (ZIP)** to export all selected native-resolution PNGs in one uncompressed ZIP archive.
   - You can also scrub manually in the video player and click **Capture current frame** at any moment to add a manual lossless capture to your results.

---

## 2. Set Up Google Photos Integration

Fotograma uses the **Google Photos Picker API** (`photospicker.googleapis.com`), which grants temporary read-only access **only** to the specific videos you choose in Google's official picker UI.

### Step 1: Enable the API in Google Cloud Console

1. Open [Google Cloud Console](https://console.cloud.google.com/) and select or create a project.
2. Go to **APIs & Services > Library**.
3. Search for **Photos Picker API** and click **Enable**.

### Step 2: Configure the OAuth Consent Screen

1. Go to **Google Auth Platform > Branding / Audience** (or **APIs & Services > OAuth consent screen**).
2. Choose **External** (or **Internal** if using a Google Workspace organization).
3. Fill in the required app name and contact email.
4. Under **Data Access / Scopes**, add:
   ```text
   https://www.googleapis.com/auth/photospicker.mediaitems.readonly
   ```
5. While the app is in **Testing** mode, add your Google account email under **Test users**.

### Step 3: Create OAuth 2.0 Web Credentials

1. Open [APIs & Services > Credentials](https://console.cloud.google.com/apis/credentials).
2. Click **Create Credentials > OAuth client ID**.
3. Select **Web application** as the Application type.
4. Under **Authorized redirect URIs**, add every environment URL where you run Fotograma:
   - **Local development:** `http://localhost:3000/auth/callback`
   - **AI Studio Development URL:** `<your-dev-run-app-url>/auth/callback`
   - **AI Studio Shared / Deployed URL:** `<your-shared-run-app-url>/auth/callback`
   *(Tip: You can also copy the exact active Redirect URI directly from the **Import from Google Photos** modal inside the app.)*
5. Click **Create** and copy the **Client ID** and **Client Secret**.

### Step 4: Configure Secrets

- **In AI Studio:** Open **Settings > Secrets** and add:
  - `GOOGLE_PHOTOS_CLIENT_ID`
  - `GOOGLE_PHOTOS_CLIENT_SECRET`
- **In local development:** Add them to your `.env` file (along with `APP_URL="http://localhost:3000"`) and restart `npm run dev`.

### Step 5: Import Videos from Google Photos

1. Click **Import from Google Photos** in Fotograma.
2. Click **Connect with Google Photos** and approve the read-only Picker permission in the popup window.
3. Click **Open Google Photos picker**, select one or more videos in the Google Photos window, and click **Done**.
4. Your picked videos appear inside Fotograma. Click **Load video** on any item to stream it directly into the clarity analyzer and extract lossless PNGs.

---

## 3. Add or Customize a UI Language

Fotograma detects the user's browser language automatically from `navigator.languages` (and listens to the browser's `languagechange` event).

To add a new language (for example, Korean `ko`):

1. Open `src/i18n/translations.ts`.
2. Add `'ko'` to `SupportedLocale` and `SUPPORTED_LOCALES`.
3. Add a `ko: TranslationDictionary` object translating every key from `en` (TypeScript will flag any missing key at compile time via `npm run lint`).
4. Add `ko` to the `TRANSLATIONS` export map.
5. Optionally add a matching entry in `CALLBACK_COPY` inside `server/oauthHelpers.ts` so the OAuth popup closing screen also localizes for `Accept-Language: ko`.

---

## 4. Troubleshooting

| Issue | Cause | Solution |
| ----- | ----- | -------- |
| **Video fails to load or shows black screen** | Browser lacks decoder support for the video's codec (e.g., certain 10-bit HEVC/H.265 or AVI tracks). | Re-encode or export as standard `MP4 (H.264)` or `WebM (VP9/AV1)`, or try Chrome/Edge/Safari depending on hardware codecs. |
| **`redirect_uri_mismatch` during Google Photos login** | The active app URL's `/auth/callback` is missing from your Google Cloud OAuth client settings. | Copy the exact callback URI shown inside the **Import from Google Photos** modal and add it to **Authorized redirect URIs** in Google Cloud Console. |
| **OAuth popup closes without connecting** | Third-party cookies are blocked in an embedded preview iframe (e.g., Incognito mode or strict tracking prevention). | Allow third-party cookies for the preview origin or open the app directly on its `APP_URL` tab. |
| **Popup blocked warning** | Browser blocked `window.open` for OAuth or Google Photos Picker. | Allow popups for the app origin and click the button again (or use the **Reopen picker** link). |
| **Google Photos video download says link expired** | Google Photos Picker `baseUrl` tokens expire after ~60 minutes or if a video is still processing. | Click **Pick other videos** in the Google Photos modal to start a fresh picker session. |
| **Type or build check after editing translations** | Missing key in one of the locale dictionaries. | Run `npm run lint` (`tsc --noEmit`) to see the exact missing translation key. |
