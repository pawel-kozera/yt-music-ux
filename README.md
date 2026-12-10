# YT Music UX

YT Music UX is a desktop browser extension that adds a release feed, podcast tools, playlist review and an optional simpler Home to [YouTube Music](https://music.youtube.com/).

## Install from GitHub

Requires desktop Chrome or Brave. Sign in to YouTube Music to use your library and followed feeds.

1. Open **Releases** on this repository. Under **Assets**, download `yt-music-ux-v2.22.0.zip`. Choose the named extension ZIP. GitHub also lists separate source archives.
2. Extract the ZIP into a folder you can keep, such as `Documents/YT Music UX`.
3. Open `chrome://extensions` in Chrome or `brave://extensions` in Brave.
4. Turn on **Developer mode**, select **Load unpacked**, and choose the extracted folder containing `manifest.json`.
5. Open or reload YouTube Music. **Releases** and **Podcasts** appear in the sidebar. Pin **YT Music UX** from the browser’s Extensions menu to reach its settings quickly.

### Update an existing installation

Extract the latest release into the same folder you originally loaded. Replace matching files, select **Reload** on the extension card, then refresh YouTube Music. Updating the same folder keeps your browser-stored settings and cached data.

## What you can do

- **Releases.** See music from followed artists. Filter by release type or date, then play, queue or save releases to a playlist. The first scan can take a while for a large library.
- **Podcasts.** Switch between Covers and List, browse followed shows, and jump to **All unplayed**, **In progress** or **Saved**. Episode actions include **Play next**, **Add to queue** and **Save for later**. Look for **Episode filters** on individual show pages.
- **Playlist review.** Select **Review** above a playlist’s tracks to find exact repeats, unavailable tracks and possible alternate recordings. Choose what to keep, omit or swap, then save a private cleaned copy. The source playlist stays intact when you save a copy.
- **Alternative Home.** Turn on **Replace Home** in the extension popup. Browse playlists, music releases, podcasts and library tracks from the Home tab. Pin favourite playlists and play items directly from the page.
- **Playback and layout.** Optional controls include shuffling loaded **Up next** tracks, volume normalisation, experimental crossfade, centred playback controls, artwork placement and an always-visible volume slider. Open the popup for display options, including **Hide Cast**, **Hide Explore** and **Hide Upgrade**.

<img width="1920" height="1045" alt="Screenshot 2026-12-10 201518" src="https://github.com/user-attachments/assets/08c79045-f7d0-412b-b6e3-7272e7dd0408" />

<img width="1920" height="1045" alt="Screenshot 2026-12-10 201451" src="https://github.com/user-attachments/assets/9d3e809c-58d0-4030-9990-b89648d0ba60" />

<img width="1920" height="1045" alt="Screenshot 2026-12-10 201526" src="https://github.com/user-attachments/assets/3386b1c7-c5df-47ee-995c-3cf9ccdc3098" />

<img width="1920" height="1045" alt="Screenshot 2026-12-10 201540" src="https://github.com/user-attachments/assets/c2e26790-2c86-4c04-84db-34b03bbaf23b" />

## Privacy and compatibility

Settings and extension-managed data such as playlist pins and saved podcast episodes are stored in your browser. The extension uses your active YouTube Music session to read library data and carry out actions you choose. There’s no separate extension account or external data service.

Release dates, podcast progress and some controls depend on what YouTube Music exposes in your account and layout. Crossfade is off by default and only runs when a compatible upcoming track can be buffered. **Play next** and **Add to queue** need an active queue.

If a feature stops working, reload the YouTube Music tab. When reporting a problem in **Issues**, include the extension version, browser version, and steps to reproduce it. Remove account details from screenshots.

YT Music UX is an independent project. It is unaffiliated with YouTube or Google. Icon credits and licence notices are included in the extension package.
