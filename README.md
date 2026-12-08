# HIIT Audio Test

A one-page test to find out whether an iPhone web app can work as a family HIIT interval timer:
chimes and spoken cues over Spotify or Apple Music, the screen kept awake, and timing kept
against the real clock.

- Plain HTML, CSS and JavaScript. No libraries, no build step, no network calls after load.
- Chimes are generated on the phone (Web Audio, or WAV files made in the page for the audio element).
- Results stay in the phone's local storage; "Copy results" puts them on the clipboard.

Run the tests with `npm test`. Live at https://b-w-s-projects.github.io/hiit-audio-test/
