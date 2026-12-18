# YT Music UX

<img width="72" height="72" alt="YT Music UX logo" src="https://github.com/user-attachments/assets/eb16cba6-ee6d-42ff-bac3-416f419f9674" />


An open-source extension from PK Studio for making YouTube Music easier to use on desktop. It’s part of an independent project to improve everyday UX in popular products.

[PK Studio](https://pkozera.com) · [Source and issues on GitHub](https://github.com/pawel-kozera/yt-music-ux) · [Downloads](https://github.com/pawel-kozera/yt-music-ux/releases)

<img width="1379" height="803" alt="Screenshot 2026-12-12 083226" src="https://github.com/user-attachments/assets/8fc92a98-04ca-4503-abdd-3cb830299176" />
<img width="1379" height="803" alt="Screenshot 2026-12-12 083333" src="https://github.com/user-attachments/assets/84921de6-f218-4157-a648-084a4a5c2591" />
<img width="1379" height="803" alt="Screenshot 2026-12-12 083257" src="https://github.com/user-attachments/assets/9333eb16-db56-4852-bcc6-9c48ed74ef2a" />
<img width="1379" height="803" alt="Screenshot 2026-12-12 083240" src="https://github.com/user-attachments/assets/07c999d7-454f-44d9-925d-bfaeccfde8e1" />

## Install

Use the ZIP for your browser from GitHub Releases, then reload your signed-in YouTube Music tab.

- **Chrome or Brave.** Extract the Chromium ZIP. Open `chrome://extensions` or `brave://extensions`, enable **Developer mode**, and choose **Load unpacked**. Select the folder containing `manifest.json`. If you already use an unpacked copy, replace the files in its existing folder and select **Reload** to keep your settings.
- **Firefox 140 or later.** Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select the Firefox ZIP. If Firefox asks, allow access to `music.youtube.com`. This install lasts until you restart Firefox. Permanent installation requires a Mozilla-signed build.

## What you can do

| Feature | Where to find it |
|---|---|
| **Releases** | Open **Releases** in the sidebar to see new music from artists you follow. Filter by date or release type, then play, save or queue what you find. **Followed artists** shows which artists were checked. |
| **Podcasts** | Open **Podcasts** to see new episodes, listen to saved episodes and find unplayed ones. On a show page, open **Episode filters** to search or sort that show’s episodes. |
| **Replace Home** | Enable it in extension settings for a Home with My playlists, Releases, Podcasts and Music. Each section has **Show more** when there are more items. Pin playlists to keep them near the top. |
| **Artist songs by plays** | Open an artist page. Songs with available play counts appear most played first. Open the full Songs list to see more tracks. |
| **Shuffle playlists** | In **Library → Playlists** or the replacement Home, select at least two playlist cards and choose **Shuffle & play**. Duplicate tracks and unavailable tracks are skipped. The mix plays in **Up next**. |
| **Release years** | Enable this setting to see album release years next to tracks where YouTube Music provides them. |
| **Playback and artwork** | Use the extension settings to shuffle **Up next**, turn down louder tracks, fade between supported tracks, adjust the player bar or keep artwork still. |
| **Navigation** | Use the extension settings to hide Explore, Cast or Upgrade individually. |

### Clean up a playlist

1. Open a playlist and select **Review**. Check **Exact repeats**, **Unavailable** tracks and **Possible versions**. Use **Find versions** to compare another recording.
2. Select **Save cleaned copy**. Review what will be kept or omitted, or use **Find audio** to choose a replacement recording.
3. Name the playlist and select **Create private copy**. The copy keeps the selected track order. Your original playlist stays intact.

To add selected tracks to another playlist you own, choose **Add selected to playlist** in the copy editor. Existing copies of the same track are skipped. To replace an individual track in an owned playlist, enable **Track replacement**, open **Find versions** and confirm **Replace**.

### Playback notes

**Crossfade** is off by default. It works when the next track supports overlapping playback. Set the fade length from 2 to 12 seconds. **Shuffle Up next** works on the tracks already in the queue. Turn off YouTube Music’s shuffle before using it.

## Privacy and feedback

The extension works with your signed-in YouTube Music tab. It stores settings and saved views in your browser. It has no separate account, analytics or external data service.

To report a problem, include your browser version, extension version and the steps that led to it. [Open a GitHub issue](https://github.com/pawel-kozera/yt-music-ux/issues).

## Source and credits

The Chromium and Firefox packages contain the extension source. Both put `manifest.json` at the root. The Firefox package also includes its Gecko extension settings.

Created by [PK Studio](https://pkozera.com). The play mark is supplied by PK Studio. Interface icons include assets from [Material Design Icons](https://pictogrammers.com/library/mdi/) and Material Symbols, licensed under Apache 2.0. The licence is included in the `icons` folder. YT Music UX is an independent project.
