# Changelog

To update your own panel, sync your copy with this repository on GitHub. The AWS stack only needs an update where it says so.

## Unreleased

No stack update needed. The server script comes from the panel, so it is new with the next run.

**More reliable**
- The budget card no longer keeps showing an old amount after you changed it in AWS: it reads it again when older than 10 minutes, and has a button for it.
- A job without a progress file starts. Before, it could be saved and priced, but every start ended with "invalid recipe" (nothing ran, nothing was charged).
- Results are saved even while the job is still writing them. Before, one file that grew or disappeared at that moment could keep the whole package from being saved.
- Result files may have any name: spaces, line breaks, a leading dash.
- After a Spot notice the run ends as "interrupted", also when AWS shuts the server down before the panel looks.
- Ubuntu's own updates no longer make an install command fail; `apt-get` waits for the lock.
- The watchdog keeps watching the other regions when one does not answer, tries a failed termination again, and looks for a server when AWS's answer to a start got lost.
- Looking up prices of other servers and uploading files can no longer overwrite a newer state of the panel.
- A new Cloudflare Access key works at once instead of after up to an hour.

**Easier**
- Edit a saved job, or bring it to the current version of its code, without creating it again.
- A new job shows up in the list at once after saving (in the demo it could take up to 30 seconds).
- The region no longer runs into the look buttons at the top of wide pages.
- The panel and the guides now say how long results stay in your bucket: 30 days unless you set another number in the stack. A later download says so instead of blaming the run.
- The install guide follows Cloudflare's current menus (one-click Access for the panel's address).
- Stopping a run asks once more.
- On phones all boxes are equally wide; on narrow ones nothing is cut off at the right edge any more.
- Input files: the panel and the guides now name the real deadline. A price request expires after 24 hours, not 60.
- The demo no longer says it found a version of code it never read, and its own computation is labelled as running in the browser.
- `/api/health` names a setting that is filled in but malformed. The Access team may be pasted as a whole address.
- Every finished run has a receipt: server, place, code version, time, maximum price before and upper bound of the cost after.
- Pass a job on as a link or as a "Run with Burstdeck" button for a README. The link fills in the form in the other person's own panel and starts nothing. Such a job stays marked, never replaces another job, and shows command and cost before you approve.
- "What exactly runs" on every ticket now also names the command and the install step.
- The demo on burstdeck.dev computes for real: the browser estimates π on up to eight cores for twelve seconds and hands over the result as a file. No server, nothing leaves the device.
- Suggestions for Rust, Go and make projects.

## 1.0 (2026-12-06)

Tested end to end on real AWS: stack update, setup check and runs with input files.
