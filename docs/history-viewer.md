# Review a portable history

Open **Open history file** from the home page, or visit `/history` on the
PotamPad installation. Choose or drag in a room's history JSON. No account,
room link or reviewer session is needed. The viewer reads the file entirely on
your device. It never executes its code, sends the history over the network,
or persists its contents in browser storage.

Use the timeline or history rows to select a revision. The playback position
can lie between recorded events while the code shows the last applied revision.
Play or pause at that exact position, adjust speed without losing progress,
step between revisions, or select Final. The Skip long pauses checkbox next to playback speed compresses gaps
longer than three seconds at 1×. Select a run
to inspect its recorded output and code. Notes includes saved versions where
the file contains them. Summary is computed locally from the journal. Calendar
dates and times use your browser's local time zone. Save code downloads the
selected read-only document. The shared editor appearance settings and panel
sizes are stored on your device.

## Offline use and trust

Download the standalone viewer from `/history-viewer.html` on the installation. Keep the
resulting HTML and the original JSON files. Open the HTML directly from disk,
even without a network connection. Language support, fonts and the installation's
trusted public keys are included in the downloaded HTML. The normal build also
produces `dist/history-viewer.html`; an unconfigured static copy has no trusted
keys until the installation serves it with its own public key set.

Get the viewer from an installation you trust, preferably through HTTPS, before
going offline. A valid signature confirms that the holder of a trusted
installation key produced the unchanged file. It cannot verify the real-world
identity of participants or protect the confidentiality of the file. The viewer
also independently validates the portable history structure, event and revision
sequence, recorded participants, group boundaries, execution records, note
versions and summary where available. It replays the document and checks its
final text, revision and language. Old unsigned version 1 history files are
supported alongside version 2. Contradictory data is reported as a file error;
signature verification is a separate check.

A green outlined shield means the signature verified with a trusted key. A
neutral shield means the file is unsigned. An amber outlined shield means the
file’s signing key is absent from this installation’s trusted key set and its
authenticity cannot be confirmed. A red warning means the signature or its
format failed verification. Press the indicator for details. Keep the original
bytes when sharing JSON because even whitespace changes may invalidate the
signature. A missing signature provides no proof of origin. If the browser does
not support Ed25519 Web Crypto, the signature indicator is hidden and the local
history is still available. HTTP over ordinary LAN hosts commonly lacks this API.

After key rotation, obtain a fresh offline viewer from the trusted installation.
An old copy has the key set embedded at download time and cannot learn about
key revocation while offline. See the backend's [portable history format and
signing profile](https://github.com/AlekseyLobanov/potampad/blob/master/api/history.md).

History files contain the full exported journal, including deleted code,
participant names, runs and previous note versions. Share them only with intended
recipients. To view a room from a Classroom archive, extract its individual
`rooms/<UUID>/history.json` and open that JSON.
