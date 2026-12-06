# Eingabedateien – Entwurf

Stand 05.12.2026, Fassung 2 nach der Prüfung durch Gemini, mit Nachprüfung. Lokal gebaut, noch nicht veröffentlicht. Abweichungen beim Bauen stehen unten unter „Beim Bauen geändert“.

## Worum es geht

Viele Jobs brauchen Daten, die nicht ins Git gehören: eine Messreihe, eine Tabelle, ein Modell. Bisher geht nur, was im Repository liegt. Ziel: Dateien im Browser auswählen, sie liegen dann beim Lauf im Ordner `inputs/` neben dem Code.

## Ablauf für den Nutzer

1. Preis holen wie bisher. Das Ticket hat eine neue Zeile **Eingabedateien** mit „Dateien wählen“.
2. Die Dateien laden hoch, mit Fortschritt. Jede Datei hat einen Knopf zum Entfernen.
3. Das Ticket zeigt Namen, Größe und Prüfsumme jeder Datei. Die Freigabe gilt genau für diese Dateien.
4. Klappe öffnen, roten Knopf halten. Der Server findet die Dateien in `inputs/`.

Die Dateien gehören zum Lauf, nicht zum gespeicherten Job. Der nächste Lauf fängt leer an.

## Zwei Wege, Empfehlung: Weg A

**Weg A: über das Pult (empfohlen für 1.0).** Der Browser schickt jede Datei an dein Pult. Das Pult reicht sie als Strom direkt in deinen Bucket weiter und rechnet dabei die SHA-256-Prüfsumme. Das ist derselbe geprüfte Weg wie beim privaten Code (`uploadArchive`, einteilig oder in 16-MB-Teilen, Abbruch räumt auf).

- Vorteil: keine CORS-Regel am Bucket, kein neuer Parameter, kein Schlüssel im Browser.
- Grenze: Cloudflare nimmt im Gratis-Tarif höchstens 100 MB je Anfrage an. Also höchstens 100 MB je Datei.
- Grenze insgesamt: 20 Dateien, zusammen höchstens 1 GB.

**Weg B: direkt vom Browser zu S3 (später, für große Daten).** Das Pult gibt eine vorab signierte Adresse heraus, der Browser lädt direkt hoch. Das ginge bis 5 GB je Datei, braucht aber eine CORS-Regel am Bucket mit der Adresse des Pults (bei eigener Domain eine zweite) und eine Signatur, die höchstens 15 Minuten gilt. Das hebe ich mir auf, bis jemand mehr als 100 MB je Datei braucht.

## Wo die Dateien liegen

- Schlüssel: `inputs/<runId>-<32 hex zufällig>/<Dateiname>`. Der Zufallsteil wird beim ersten Hochladen eines Laufs festgelegt.
- Dateinamen: nur Buchstaben, Ziffern, `.`, `_`, `-`, höchstens 100 Zeichen, nicht mit `.` am Anfang. Kein Ordner, kein `..`. Doppelte Namen ersetzen die alte Datei.
- Lebensdauer: Regel `expire-inputs`, 3 Tage. S3 rundet dabei auf die nächste Mitternacht UTC, löscht also frühestens nach 72 Stunden. Das Pult nennt eine Datei schon **nach 60 Stunden** abgelaufen und verlangt neues Hochladen, damit S3 sie nie zwischen Freigabe und Download des Servers wegräumt.
- Hochladen **nacheinander**, eine Datei nach der anderen. So hält das Pult höchstens einen Puffer von 16 MB, weit unter den 128 MB Speicher eines Durable Object.

## Rechte (Vorlage)

- StartRole: `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload` nur auf `inputs/${aws:PrincipalTag/run}-*`. `GetObject` ist nötig, weil S3 für `HeadObject` keine eigene Aktion kennt. Das Pult nimmt die Rolle beim Hochladen mit dem Tag des Laufs an, genau wie bei der Freigabe.
- ServerRole: `s3:GetObject` auf `inputs/*`, kein `ListBucket`. Der Server kennt nur die Namen aus seinen Startdaten.
- Bestehende Installationen brauchen ein Stack-Update. Die Einrichtungsprüfung bekommt eine Zeile „Eingabedateien“, wie bei privatem Code.

## Freigabe bindet die Dateien

- Der Lauf speichert die Liste: Name, Größe, SHA-256, Schlüssel.
- Die Liste geht in die Bedingungen (`terms`) ein. Das Pult bestätigt die Bedingungen **einmal, wenn die Warteschlange leer ist**, nicht nach jeder Datei. Bis dahin ist die Klappe gesperrt (wie heute bei „Preis wird bestätigt“).
- Bei der Freigabe schreibt das Pult die Liste als `inputs/<runId>-<hex>/.manifest.json` in den Bucket. In die Startdaten kommen nur deren Schlüssel und **eine** SHA-256 über das Manifest. So bleiben die Startdaten klein, egal wie viele Dateien. (Heute sind sie etwa 7,4 KB, die Grenze von AWS liegt bei 16 KB.)
- Bei der Freigabe prüft das Pult mit `HeadObject` jede Datei: da, gleiche Größe. Fehlt eine, startet nichts, und das Ticket sagt welche.
- Gibt es Dateien, prüft das Pult, ob die Platte reicht: 4 GB (Ubuntu, Code) + Dateien + noch einmal so viel Platz wie die Dateien ≤ `diskGiB`. Eine kleine Datei passt so auf die üblichen 8 GB. Sonst Hinweis, die Platte im Job größer zu wählen.

## Auf dem Server

- `boot.sh` lädt das Manifest, prüft seine Prüfsumme, lädt dann jede Datei nach `repo/inputs/<Name>` und prüft deren Prüfsumme. Stimmt eine nicht, läuft nichts (wie beim privaten Code).
- Ordner `repo/inputs` gehört `root:runner` mit `0550`, Dateien `root:runner` mit `0440`. Der Job kann sie lesen, aber nicht ändern, löschen oder ersetzen. Wer schreiben muss (zum Beispiel SQLite mit Sperrdatei), kopiert die Datei vorher. Das steht in der Anleitung. Umgebungsvariable `BURSTDECK_INPUTS` zeigt auf den Ordner.
- Liegt im Repository schon ein Ordner `inputs/`, bricht der Lauf mit klarer Meldung ab, statt still zu mischen.

## Schaufenster

In der Demo lädt nichts hoch: Die Dateien werden nur im Browser gelesen, um Name, Größe und Prüfsumme anzuzeigen. Ein Satz sagt das.

## Was ich bewusst weglasse

- Kein Ordner-Hochladen, keine Archive automatisch entpacken. Wer viele Dateien hat, packt sie selbst und entpackt im Skript.
- Keine Dateien am gespeicherten Job.
- Kein Weg B in 1.0.

## Grenzen sichtbar machen (Steve, 05.12.: „für den Vollhorst denken“)

Grenzen stehen dort, wo man sie braucht, nicht nur in der Anleitung:

- **Direkt am Knopf „Dateien wählen“**, immer sichtbar:
  - Höchstens 100 MB je Datei, 20 Dateien, zusammen 1 GB.
  - Die Dateien werden nach 3 Tagen gelöscht, wenn der Lauf nicht freigegeben ist.
  - Größer? Lade die Daten im Skript selbst herunter, zum Beispiel von einer Download-Adresse.
  - Bei `.zip`, `.tar.gz`, `.gz` zusätzlich: „Denk beim Plattenplatz ans Entpacken.“
  - Die Dateien sind auf dem Server nur lesbar. Zum Ändern erst kopieren.
- **Vor dem Hochladen prüft der Browser:** Ist eine Datei zu groß, zu viele oder zusammen zu viel, lädt nichts hoch. Die Meldung nennt die Datei und die Grenze, zum Beispiel: „messung.csv hat 240 MB. Höchstens 100 MB je Datei.“
- **Falscher Name:** Die Meldung nennt das erlaubte Muster und schlägt einen Namen vor, statt still umzubenennen.
- **Platte zu klein:** Das Ticket nennt die nötige Größe und wo man sie im Job einstellt.
- **Datei abgelaufen:** Das Ticket nennt die Datei und sagt „neu hochladen“.
- **Stack zu alt:** Die Meldung sagt wörtlich, dass der Stack in CloudFormation aktualisiert werden muss.
- **Anleitung und README:** Abschnitt „Eingabedateien“ mit denselben Grenzen.

## Entschieden (Steve, 05.12.)

- 100 MB je Datei, 20 Dateien, 1 GB je Lauf.
- Hochgeladene Dateien verfallen nach 3 Tagen (Pult: nach 60 Stunden).

## Beim Bauen geändert

- **Startdaten jetzt gzip-komprimiert.** Beim Messen zeigte sich: Schon vor den Eingabedateien lagen die Startdaten im ungünstigsten Fall (längste erlaubte Befehle) bei 15 890 von 16 384 Bytes. Mit dem Eingabe-Teil wären es 17 780 gewesen. Das Pult schickt die Startdaten deshalb gzip-komprimiert; cloud-init auf Ubuntu erkennt gzip und entpackt vor dem Ausführen (dokumentiert unter „Gzip Compressed Content“). Komprimiert sind es im ungünstigsten Fall unter 12 KB. Die Tests prüfen, dass das Entpackte Byte für Byte das Skript ist. **Noch nicht auf echtem AWS geprüft.**
- **Ordner:** `inputs/` liegt im Arbeitsordner des Jobs (`repo/<workdir>/inputs`), nicht in der Wurzel des Repositorys. Der Job findet die Dateien so mit `inputs/<Name>`.
- **Reihenfolge auf dem Server:** Code, dann Setup, dann Eingabedateien, dann Job. So gibt das `chown` nach dem Setup die Dateien nicht dem Job-Benutzer.
- **Ergebnisse:** Mit `**` als Ausgabe werden die Eingabedateien nicht noch einmal als Ergebnis gespeichert.

## Nach der zweiten Prüfung durch Gemini

- **Manifest heißt `.manifest.json`.** Nutzerdateien dürfen nicht mit einem Punkt beginnen, eine Kollision ist damit ausgeschlossen. Vorher hätte eine hochgeladene `_manifest.json` überschrieben werden können.
- **Eine Auflistung statt 20 Einzelprüfungen.** Vor dem Start listet das Pult das Präfix des Laufs einmal auf (`ListObjectsV2`) und vergleicht die Größen. Dafür bekommt die StartRole `s3:ListBucket` nur mit der Bedingung `s3:prefix` = `inputs/${aws:PrincipalTag/run}-*`. `s3:GetObject` für das Pult entfällt wieder.
- **Unteranfragen gezählt:** Der schwerste Start (100 MB privater Code + 20 Dateien) braucht im Test 20 Unteranfragen. Ein Test hält die Grenze bei 30 fest, das Limit von Cloudflare im Gratis-Tarif liegt bei 50.
- **Fehler beim Zählen gefunden und behoben:** Kam von GitHub ein Datenstück, das größer war als ein ganzer Teil (16 MB), lief der Puffer beim Hochladen über. Bei echtem GitHub kommen kleine Stücke, deshalb fiel es nicht auf. Der Puffer ist jetzt neu geschrieben und getestet, auch für Stücke über mehrere Teile.
- **`-e` und `-L`:** Eine Datei oder ein (auch toter) Link namens `inputs` im Repository oder nach dem Setup bricht den Lauf ab. `mkdir` folgt keinem Link.
- **Skriptkopf:** Ein Test prüft, dass das Skript auch nach dem Entpacken ab Byte 0 mit `#!/bin/bash` beginnt, ohne BOM oder Leerzeile.
- **Fehlersuche:** In der AWS-Konsole zeigt „View user data“ bei gzip nur Binärdaten. Die Startdaten stehen lesbar in den Tests; für die Fehlersuche zählen ohnehin die Ereignisse im Pult und das Protokoll im Bucket.
