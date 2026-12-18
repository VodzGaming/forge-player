# Forge Player

A music player for your phone that keeps your own music and your Suno songs in one library. It's an installable web app: it works on Android and iPhone, with no app store, and it keeps working offline once installed.

## What it does

- **Your phone's music.** Choose **Link music folder** (browsers that support it: nothing is copied and it re-reads the folder each visit) or **Add songs**, which copies the songs into the app. It reads title, artist, album and artwork from MP3, M4A/AAC and FLAC files. For other files it uses the filename (`Artist - Title.mp3`).
- **Your Suno songs.** Paste `suno.com/song/…` links, one or a whole list. On Android you can also share a link to the app from the share sheet. Songs stream straight from Suno, and the download button saves the MP3 to your phone and keeps a copy in the app for offline play.
- **A proper player.** Mini player and full-screen player, shuffle, repeat (all or one song), play next, search, sort, lock-screen and headphone controls, and it remembers where you left off.

## Limits

- **Suno has no official API.** The app uses the public file address Suno's own share player uses (`cdn1.suno.ai/<song-id>.mp3`). If Suno changes it, streaming and downloads stop until the app is updated.
- **Suno may block in-app downloads.** If it does, the download button opens the MP3 in your browser instead. On Android tap ⋮ → Download; on iPhone tap Share → Save to Files. Suno's own ⋯ → Download menu always works.
- **Short links** (`suno.com/s/…`) don't contain the song ID. Open one and copy the full `/song/` address it lands on.
- **iPhone:** iOS doesn't let any web app read the Apple Music library. You can add songs that are in the Files app.
- Songs added with **Add songs** are copied into the browser's storage. They use space on your phone, and clearing the browser's data for the site deletes them.

## Hosting (GitHub Pages, free)

1. Push these files to a GitHub repository.
2. Go to **Settings → Pages → Build and deployment**, set Source to **Deploy from a branch**, choose **main** and **/ (root)**, then Save.
3. After about a minute, open `https://<your-username>.github.io/<repo-name>/` on your phone.
4. Install it. On Android (Chrome): ⋮ → **Install app** (or use the app's Install button). On iPhone (Safari): **Share → Add to Home Screen**.

## Files

| File | What it is |
| --- | --- |
| `index.html` | Page layout |
| `app.css` | Styles |
| `app.js` | Everything else: tag reading, library storage (IndexedDB), player, Suno |
| `sw.js` | Service worker, so the app opens offline |
| `manifest.webmanifest` | Install details, icons, Android share target |

After changing `app.js` or `app.css`, bump `SHELL` in `sw.js` (for example `forge-shell-v2`) so installed copies pick up the update.
