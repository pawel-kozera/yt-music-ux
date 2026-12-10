# YT Music UX 2.22.0

An independent browser extension with a followed-artist release feed and playlist search inside YouTube Music.

## Install or update

1. Extract the ZIP into its own folder. In Chrome or Brave, open `chrome://extensions` or `brave://extensions`.
2. Turn on **Developer mode**, select **Load unpacked**, and choose the folder containing `manifest.json`.
3. When updating an existing unpacked install, copy the new files into its existing folder and select **Reload** for the extension. Keep only one copy enabled.
4. Reload your signed-in YouTube Music tab and select **Releases** in the sidebar.

The release ZIP also has `manifest.json` at its root for upload through the Chrome Web Store Developer Dashboard. Use the unpacked ZIP when updating an existing local install to keep your settings and release cache.

## Settings

Select the **YT Music UX** icon in the extensions toolbar. **Releases**, **Automatic refresh**, **Playlist search** and **Playlist review** are on by default. Changes apply to open YouTube Music tabs. After the first scan, automatic refresh checks daily while YouTube Music is open. Select **Weekly** in the popup if you prefer fewer checks. The feed opens from its cache, and a missed check runs when you next open or return to YouTube Music. Use **Refresh now** for a manual check. Partial scans retain cached releases for artists that couldn’t be checked. Turning off the feed keeps its cached releases and hidden items. **Possible versions** can be switched off separately from the rest of playlist review.

Open **Navigation** to hide the **Cast** button in the YouTube Music header, or hide **Explore** and **Upgrade** where YouTube Music exposes them as recognised guide destinations. Both switches are off initially and affect the expanded and compact guides. The destinations remain accessible by URL.

## Alternative Home

Turn on **Replace Home** in the extension popup. The existing Home tab switches to four sections: **My playlists**, **Releases**, **Podcasts** and **Music**. Open saved playlists, releases from followed artists, new podcast episodes, and tracks from your library. Use the Play controls on Home without opening each item first. Pin playlists to keep them at the front of the row. Home shows recent available releases and uses **Liked music** as a fallback if the Library songs preview cannot be loaded. Use the refresh button to retry Home previews. The control is off by default and can be turned off at any time to restore YouTube Music’s Home.

## Using the feed

- Select **Followed artists** to search the list and check scan outcomes. **Retry failed** only checks artists with an incomplete or failed result. If the followed list itself couldn’t finish loading, **Retry full scan** rechecks the list as well.
- Releases has its own browser history entry. Reach it from the full sidebar, the compact rail or the header shortcut when both are hidden. Back and Forward restore the release type, date range and scroll position. The feed uses the host page’s scrollbar.
- **This year** uses the release year. The 30- and 90-day ranges use confirmed album-level dates when available. Releases with year-only metadata remain in **Any date**. Date checks run on demand.
- Use **Add to playlist** in a release’s actions menu to search your playlists by title. The picker marks incomplete results if pagination is interrupted.
- Play, shuffle, queue, save, share and hide releases from their actions menu. Bulk actions show their limits when the visible list exceeds them. Play next and Add to queue use the active YouTube Music queue and leave the current track playing. If the queue is empty, start a track first. Bulk playback asks before creating a private playlist when queue controls are unavailable.
- Feed and hidden-release state are stored locally by account when YouTube Music provides a stable account identifier. An in-place update from 2.13 keeps its account-specific cache and hidden releases.

## Podcasts

Open **Podcasts** from the sidebar. Use **Covers** or **List**, jump to **In progress** or **Saved**, or choose a followed show directly from the show selector. The view uses YouTube Music’s **New episodes** list for the shows you saved to your library. It checks on opening when the cached feed is due and also supports manual refresh.

Select **All unplayed** to check the catalogues of all your followed shows for episodes marked as unplayed or without a recorded start. The first check can take a while. **Hide played** also keeps in-progress episodes visible. Search by episode or show, filter by status, or sort by newest, oldest, title or known duration. Large results are displayed in batches. Across shows, episodes without a confirmed date are listed after dated episodes. Use the episode menu to play next, add to the native queue, save for later, mark played or unplayed, or open episode details. Queue actions require an active YouTube Music queue.

On an individual YouTube Music show page, open **Episode filters** above the track list. You can search, use **Hide played**, or choose **Played**, **Unplayed**, or **In progress**. **Newest first** uses the show’s episode order when dates are missing and **Oldest first** reverses it. Collapse **Episode filters** to return to the original list.

The extension displays playback progress when YouTube Music provides it. Pausing a tracked episode after 30 seconds can also mark it in progress locally. Saved episodes and manual listening status are stored locally by YouTube Music account and stay available after an episode leaves the native feed. Finishing a tracked episode in the same tab marks it played. **Podcast library** opens the native view for managing followed shows.

## Review a playlist

Open a playlist and select **Review** above its tracks. On layouts without a track list, look in the playlist header. The report groups repeated copies of the same YouTube Music track and lists rows marked unavailable. Row numbers refer to the order returned for the scan.

**Possible versions** compares different tracks already in that playlist. It groups matching base titles and artist details when version labels, audio and video formats, or close durations provide extra evidence. Expand a group to see each row, original title and available metadata. Live performances, remixes and edits retain their labels and are shown separately from exact repeats. If a playlist page can’t be read, the report marks the results incomplete and offers **Retry scan**. Close the report to cancel the scan. Opening Review reads the current playlist and shows its findings without editing anything.

Use **Find versions** on an unavailable track or an expanded possible-version group to search the YouTube Music catalogue. The search uses the track title and artist, then compares returned tracks by title, artist, edition and available duration or format. Links open in a new tab for listening.

## Save cleaned copy

Select **Review → Save cleaned copy** after a complete scan. The initial choices keep the first available occurrence of each exact track. Use the row checkboxes and **Keep selected** or **Omit selected** to change multiple rows across pages. Use **Find audio** on a row to choose a specific audio match. Name the copy, check the updated counts and choose **Create private copy**. The copy preserves the selected row order. The original playlist is untouched.

## Add selected tracks to a playlist

In **Review → Save cleaned copy**, select rows and choose **Add selected to playlist**. This action uses the current Keep and Swap choices for selected rows, and skips rows marked Omit. Search for another playlist you own and confirm the destination. Exact tracks already in the destination and repeated selections are skipped. The result shows confirmed adds, skipped items and tracks whose addition couldn’t be verified. If an edit stops partway through, open the destination before trying again.

## Show release years

Enable **Release years** in the extension popup. In playlists, track search results and Library Songs, the year appears beside the track title when YouTube Music provides a clear release year for the linked album. A track’s underlying album reference can also be used when the album link is hidden in the web layout. The extension checks visible rows, reuses album results within the tab, and leaves uncertain years blank. The year describes the linked edition, so a remaster can have a later year than the original recording.

## Shuffle Up next

Enable **Shuffle Up next** under **Playback** in the popup. Open the player’s **Up next** panel and use the shuffle icon in its header. This runs a fresh random shuffle of the upcoming tracks currently loaded in the queue. The current track continues, earlier tracks stay in order, and the source playlist stays untouched. Radio suggestions and tracks YouTube Music hasn’t loaded yet are outside this action. Switch off native shuffle first if it’s active.

## Volume normalisation

Enable **Volume normalisation** under **Playback** in the popup. The extension uses the current track's loudness metadata and the player’s volume setting to apply additional attenuation only when needed. Your slider remains the listening volume control. Quiet tracks stay at their existing volume, and tracks without usable metadata, ads and live streams are skipped. Switching it off restores the volume requested by the player. Processing is local and requires no audio capture or extra permissions.

## Crossfade (experimental)

Enable **Crossfade** under **Playback** in the extension popup. The fade length is 4 seconds by default and can be set from 2 to 12 seconds. This works when the next track is already in Up next and YouTube Music supplies a playable audio stream that can be buffered in time. The extension overlaps the end of the current track with the next track, then hands playback back to YouTube Music. The queue stays in order.

Crossfade can try a second compatible stream when the first fails before the fade, and can prepare a different upcoming track if the queue changes. If a stream is unavailable or an ad, seek or skip interrupts the overlap, YouTube Music continues in its usual way. Crossfade is initially off.

## Player layout

Open **Player layout** in the extension popup. **Centre playback controls** puts Play, Previous and Next in the middle of supported desktop layouts. **Now playing position** moves the small cover, title and artist together to the left or right. **Always show volume** adds a keyboard-accessible slider that controls YouTube Music’s playback volume. If the compact player hides its usual volume area, the slider docks above the bar.

These options are independent. Narrow windows keep the original transport and artwork arrangement when the groups would crowd one another. Choose **Default** and turn off the switches to restore the original bar.

## Playback artwork

Open **Artwork** in the extension popup. **Hide floating thumbnail** hides YouTube Music’s bottom-right mini player while browsing. Use the bottom playback bar to open Now Playing. **Keep artwork still** suppresses playback-triggered scale and zoom on the recognised album cover and fits the entire cover in its frame. The two switches are independent and off by default.

## Replace one track

Enable **Track replacement** in the extension popup. In an owned playlist, choose **Review**, then **Find versions** on the exact row you want to replace. Preview a result, select **Replace…**, and confirm the original and replacement titles.

The extension checks ownership and the complete order, adds the new track, moves it to the original slot, and verifies the position before removing the original row. Replacement stops if the candidate already appears in the playlist. If an edit stops partway through, refresh the native playlist before retrying. The new track may already have been added. The range shown in the review is the order returned by YouTube Music, so use the native manual view when comparing positions.

The extension uses the signed-in YouTube Music tab and its internal catalogue and player interfaces. Release metadata and page layouts may vary by region, language or site update. No external data service is used.

## Icons

The original action icons are from [Material Design Icons](https://pictogrammers.com/library/mdi/) by Pictogrammers, Apache License 2.0.

The extension branding uses Google's **Sound Sampler** from Material Symbols Outlined, using the supplied glyph on a dark tile. The in-page Releases entry uses a monochrome Material album icon. The Apache 2.0 licence is included in the `icons` folder. The icon is bundled locally.


## Hosting on your server

For regular Chrome users, publish this ZIP as **Unlisted** in the Chrome Web Store and link your site's Install button to the store listing. For a manual personal install, host the ZIP as a download and use **Load unpacked**.

For a self-hosted deployment to compatible browsers, set `update_url` in `manifest.json` before packing, then use **Pack extension** in `chrome://extensions`. Keep the private signing key offline and reuse it for each release. Host the signed CRX over HTTPS as `application/x-chrome-extension` and serve an update XML file containing the extension ID, package URL and matching version. Standard Chrome on Windows and macOS requires enterprise policy for installation outside the Web Store.

Example update file (replace the ID and host):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">
  <app appid="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa">
    <updatecheck codebase="https://example.com/yt-music-ux/2.22.0.crx" version="2.22.0" />
  </app>
</gupdate>
```
