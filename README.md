# Athar

Athar is Arabic for a trace, or a mark: the trace of where you were.

Netflix remembers where you stopped **per account**. If you watch on your account,
then on a friend's, then on another, each one starts the show somewhere else, and
your place is gone. Athar remembers it in the browser instead, per episode, so the
account underneath stops mattering.

It also carries your place **between services**. Same show, same episode, on Netflix
one night and Prime Video the next: the position follows, as a question you can tap,
never as a jump.

It runs in Chrome, Edge and Brave. Nothing leaves the browser.

It also knows what comes next: finish an episode and the card offers the next one, by
name, when Athar can name it without guessing.

## What it does

- Watches the player on `netflix.com/watch/...` and saves the position against the
  **episode**, not the account.
- When you open an episode it has a position for, it puts you back there, once,
  automatically, three seconds before where you stopped so you do not lose a line.
- Tells you what it did, and gives you **Undo** (put me back where I was) and
  **Start over** (from the beginning, and forget this episode's position).
- On a show's own page, shows the episode you were last on, with a **Carry on** button.
- Shows every saved place in the popup as a card per episode, with **every service's
  position for that episode inside the card**: "Seal Team, S2E4, 21:14 on Netflix,
  21:21 on Prime Video".
- Across services, offers rather than jumps: a note says where the other position came
  from, and one tap takes you there.

## How it carries a place between services

Inside one service the key is exact: the service plus that service's own episode id.
That can never collide, and that is what the first version runs on.

Between services nothing survives the move except the show's name and the season and
episode numbers, so the match is a **guess** and is handled as one:

- It is **offered, never taken.** You open the episode on Prime, a note says you were
  at 12:34 on Netflix, and one tap moves the player there. A click is a fair price for
  never landing in the wrong episode.
- **Season and episode must agree on both sides.** Absolute numbering, a split season,
  or a pilot counted as episode 0 will fail to match rather than match approximately.
  Failing to offer is a small disappointment; offering the wrong episode is a broken
  promise.
- **A position is never overwritten by one from another service.** Netflix's position
  and Prime's are separate rows in the same card, and each service's player restores
  from its own.
- The show name is normalised before comparing: case, accents, punctuation, a leading
  "the", a trailing year, and language notes in brackets. It deliberately does **not**
  merge a country qualifier, a remake, or a translated title, because
  "The Office (US)" and "The Office (UK)" are two shows and merging them would put you
  in the wrong one.

## What it does not do

- **No TV app, no phone app, no console.** A browser extension can only see a
  browser. Watching on a TV, a phone, or the Netflix app on any device is invisible
  to it, and it will not follow you there.
- **No account handling.** It never reads, stores or fills your Netflix credentials,
  never signs in, never switches profiles. It reads the playback position and moves
  the player. That is all it does to Netflix.
- **No sync between devices or browsers.** Positions live in this browser profile.
  A different browser, a different profile or a wiped profile starts empty.
- **No network.** No server, no analytics, no account, no calls of any kind. The only
  storage is the extension's own local storage. This is also why there are **no
  posters** in the popup: a poster is an image fetched from the service's own CDN, and
  that would quietly weaken a promise that is worth keeping. The popup is built to look
  right without them.

### Services

Every service is one entry in `src/services.js`: a host matcher, the path patterns that
carry a per-episode id, and a title reader. Nothing in the store, the popup or the
content script is per-service, so adding one touches one file.

**Verified** means the real player has been loaded and a real episode identity read off
it. **Experimental** means the adapter is written from the service's URL shape and has
not been proven by anyone yet: it writes nothing it has not identified, and the popup
says which is which. The moment someone reports one working it stops being called
experimental, and the popup and this table change together.

| Service | Status | Episode identity |
| --- | --- | --- |
| Netflix | **verified** | `/watch/<digits>` |
| Prime Video | experimental | the ASIN in `/detail/<ASIN>` |
| Disney+ | experimental | the id in `/video/<id>` |
| Max | experimental | the id in `/video/watch/<id>` |
| Hulu | experimental | the id in `/watch/<id>` |
| Apple TV+ | experimental | the `umc.cmc.` id in the URL |
| Paramount+ | experimental | the id in `/shows/video/<id>` |
| Peacock | experimental | the id in `/playback/vod/<id>` |
| Crunchyroll | experimental | the id in `/watch/<id>` |
| Tubi | experimental | the id in `/movies/<id>` |
| Shahid | experimental | the id in `/episode/<id>` |
| HiAnime | experimental | the id in `/watch/<id>` |
| Filmzie | experimental | the id in `/movie/<id>` |
| Brocoflix | experimental | the id in `/movie/<id>` |
| Plex | **not supported** | the player URL lives in the fragment, so the id is not readable |
| OSN+ | not supported | episode URL shape unconfirmed; a matcher that never fires is worse than none |
| Starzplay | not supported | episode URL shape unconfirmed, same reason |

On a service it claims but cannot identify, Athar writes nothing and the popup says
`Cannot identify this episode yet` rather than staying quiet.

## Install it unpacked

You need a folder with the extension in it (unzip the release, or use the checkout).

1. Open your browser and go to the extensions page:
   - Brave: `brave://extensions`
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
2. Turn on **Developer mode** (a switch in the top right corner, or the left sidebar in Edge).
3. Click **Load unpacked**.
4. Pick the folder that contains `manifest.json` - the folder itself, not a file inside it.

**What you should see when it worked:** Athar appears in the extensions list with a
switch that is on, and if you click the puzzle-piece icon in the toolbar and pin it,
you get an **A** in the toolbar. Click that and the popup opens, showing a version
number and an empty list of saved places.

## Try it in two minutes

1. Play something on Netflix for a minute or two.
2. Pause, close the tab.
3. Open the same episode again.

It should come back to where you paused, with a small note in the bottom left saying
`Resumed at 12:34` and two buttons, Undo and Start over. If you see that, it is working.

To try the thing it is actually for, sign in to a different Netflix account and open
the same episode. It should still come back to your place, because the position is
kept against the episode in this browser, not against the account.

## If it does not work

Open the popup and tell me three things:

1. **The version**, at the top of the popup.
2. **What the "This tab" line says.** It reports `Player found` when Athar can see the
   video, and `Player not found` or `Athar cannot reach the player` when it cannot.
   That line is the whole diagnosis: if it says the player was not found on a page that
   is definitely playing, Netflix has changed something and the extension needs an update.
3. **What happened instead** - nothing at all, the wrong time, the wrong episode, or
   the player itself behaving oddly.

## What is proven, and what is not

This matters more than the rest of the file, because an extension that resumes you in
the wrong episode is worse than no extension.

**Proven, in a real browser, with the extension loaded exactly as it ships**
(`npm test` in this folder runs it against a stand-in Netflix page served at the real
`https://www.netflix.com` origin):

- It finds the player, reads the position, and saves it against the episode.
- It records the show, the episode label, the season and the episode number.
- It restores the position on a different account that has no progress of its own.
- It says what it did, and Undo and Start over both work.
- Two episodes of the same show keep separate positions and separate labels.
- A finished episode is not resumed.
- While the URL says one episode and the player says another - the moment a "next
  episode" swap happens - it saves nothing and restores nothing.
- The popup shows the version, the player state, and a working Carry on link.
- **Episode progression:** a finished episode stays in the list, says what is next by
  number and name, and opens the next episode; with no evidence of a next episode it
  says `Finished` and offers nothing; the last episode of a season reads
  `Season N finished` when the data shows a later season, and never points at an episode
  that does not exist.
- **Across services:** with a position saved on Netflix, opening the same show and
  episode on a second service offers it with the source named, does **not** move that
  player by itself, and carries it over on one tap.
- Each service keeps its own position for the same episode, under different keys, and
  neither overwrites the other.
- The extension made no request outside netflix.com.

**Not proven, because it needs a signed-in account:**

- That Netflix's real player exposes the same API today as the stand-in does. The
  bridge is built on what other working Netflix extensions use and on published
  documentation of that API, but I have not run it against Netflix itself.
- That Netflix's own resume and Athar's do not fight on a real page. Athar refuses to
  seek when the player is already within 15 seconds of its target, which is what
  should prevent that, and that rule is tested - but not against the real player.
- Prime Video's real page: the ASIN, the title shape, and whether the numbers are in it.
  The logic is tested against a stand-in with the documented shape; it has not been run
  against primevideo.com.
- The `?t=` parameter used by the Carry on links. It is an **undocumented** Netflix
  feature: it seeks to a time in seconds when it works, and it may be removed at any
  time. If Netflix drops it the link still opens the right episode, and Athar restores
  the position itself once the page is playing, so it degrades to "correct, one second
  later" rather than breaking.

## What comes next in a show

Athar never guesses the next episode. It knows one only from two offline sources:

1. an episode of the same show and season that it has already saved, which means you
   have been there and it knows that episode's id and name;
2. an id the page offered while you were watching, and only when the control that
   offered it also named the episode and the number was exactly the one after this one.

With neither, the card says `Finished` and stops. `Season N finished` appears only when
the saved data shows a later season of the same show, which is evidence; without it,
Athar does not claim to know that a season has ended.

## What will break, and when

- **Netflix changes its player.** The part of Netflix that Athar talks to is
  `window.netflix.appContext.state.playerApp`, and Netflix has changed it before and
  will again. All of that knowledge is in one file, `src/adapter.js`, and nowhere else,
  so the fix is one file. The popup is how you find out: `Player not found` or
  `Athar cannot reach the player` means Netflix moved something, not that your place
  was lost.
- **A cross-service match lands on the wrong show.** Two shows with the same name, a
  remake, or a translated title will not match, but a show renamed between catalogues
  might. That is why it only ever offers: if the note says the wrong show, ignore it and
  tell me what the two titles are on each service.
- **Netflix changes its page header.** The show and episode names come from the player's
  metadata first, then Netflix's page state, then the player header, then the document
  title. Four layers, so one of them going quiet is survivable. The position itself does
  not depend on any of them: it is keyed on the video id in the URL.
- **The extension will guess wrong eventually.** That is why Undo and Start over exist.
  Undo puts you back where the player was before Athar moved it; Start over goes to the
  beginning and deletes that episode's position so it stops coming back.
- **A position can be up to five seconds stale** if the tab is killed rather than
  closed, because saving runs every five seconds and on pause, seek and page hide.
- **Positions are forgotten after 180 days**, and the newest 400 are kept.

## How it decides what to save and what to restore

Two rules carry the whole thing:

1. **Nothing is saved and nothing is restored unless the URL's video id and
   `getMovieId()` agree.** On a "next episode" change Netflix updates the URL first and
   swaps the player a moment later, and during that moment the player still reports the
   previous episode. Either id alone is untrustworthy then. Requiring both to agree turns
   that window into a couple of seconds of doing nothing, instead of resuming in the
   wrong episode.
2. **One restore per episode per page load.** After it has moved the player once, it
   never moves it again on its own, so it cannot fight you. If you seek before it
   restores, it stands down.

The position is stored against the video id from the URL, which is unique per episode,
so two episodes of one show can never overwrite each other.

## Files

- `icons/` - the mark: a play triangle with the trace behind it, at 16, 32, 48 and 128.
- `src/services.js` - which services are known, how each names an episode, and whether
  it is verified or experimental.
- `src/adapter.js` - everything Netflix-specific: finding the player, the episode id, the
  names, and seeking. The only file that should need changing when Netflix moves.
- `src/content.js` - when to ask, when to save, when to move the player.
- `src/policy.js` - the decisions, as pure functions, with no browser in them.
- `src/store.js` - the saved positions, in local storage, one key.
- `src/ui.js` - the note on the page, in a shadow root so Netflix's CSS cannot touch it.
- `src/popup.*` - the popup: version, player state, saved places.
- `test/unit.test.js` - the decisions, tested in Node.
- `test/browser.test.js` - the whole extension in a real browser against a stand-in page.

## Tests

```
npm test          # unit tests, then the browser test
```

The browser test needs a Chromium that accepts `--load-extension` and an X display;
it is run here as `xvfb-run -a node test/browser.test.js`. It serves a stand-in watch
page over HTTPS and points the browser at it for `www.netflix.com`, so the extension is
tested against the real URL pattern with no test-only changes to its manifest.
