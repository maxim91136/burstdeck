# Entwurf: Privater Code für Burstdeck

Stand 05.12.2026, Fassung 2 nach der ersten Prüfung. Umgesetzt in Commit f75e675; Bedienung und Grenzen stehen in INSTALL.de.md unter „Privater Code“.

## Ziel

Ein Job darf aus einem **privaten** GitHub-Repository kommen. Dabei gelten dieselben Grundsätze wie bisher:

- Kein dauerhaft gespeicherter Schlüssel, weder im Pult noch auf dem Server noch im Repo.
- Der Server rechnet genau die freigegebene Version (Commit). Nachweisbar.
- Das Pult bekommt nur die Rechte, die es dafür braucht, und nicht mehr.

## Heute

- **Code holen:** Der Server holt den Code selbst per `git fetch` am freigegebenen Commit. Das geht nur bei öffentlichen Repositories.
- **Prüfen beim Anlegen:** Beim Anlegen eines Jobs liest das Pult den neuesten Commit (`info/refs`) und schlägt Befehle vor. Auch das geht nur bei öffentlichen Repositories.
- **Bucket-Rechte:** Der Server darf nur nach `runs/*` im Ergebnis-Bucket schreiben. Das Pult darf `runs/*` lesen.

## Vorschlag (Weg A): Das Pult bringt den Code in deinen Bucket

1. **Job anlegen:** Neues Feld „Privates Repository“. Für das Prüfen (neuester Commit, Dateiliste) gibst du ein GitHub-Token ein. Es bleibt nur als Variable im offenen Browser-Tab, nicht in `localStorage`, `sessionStorage` oder einem Cookie. Daneben steht ein Knopf „Token aus diesem Tab löschen“. Nach einem Neuladen fragt die Freigabe wieder danach. Das Pult selbst speichert es nie.
2. **Freigeben:** Das Ticket nimmt das Token aus dem Tab, sonst fragt es danach. Dann:
   1. Der Commit muss ein voller Hash sein (40 oder 64 Hex-Zeichen, wie schon heute in `src/shared/recipe.js`). Ein Branch-Name kann sich also zwischen Anlegen und Freigeben nicht ändern.
   2. Das Pult lädt das Archiv dieses Commits (`GET /repos/{owner}/{repo}/tarball/{commit}`).
   3. Es streamt das Archiv als Multipart-Upload in deinen Bucket, nach `code/<run-id>-<128 Bit Zufall>.tar.gz`, in **16-MB-Teilen**. Obergrenze **100 MB**; das reicht für Quellcode, große Daten gehören zu den Eingabedateien. Das sind höchstens 9 Aufrufe nach außen, weit unter der Grenze von 50 im Gratis-Tarif. Im Arbeitsspeicher liegt immer nur ein Teil.
   4. Es berechnet dabei die SHA-256-Prüfsumme.
   5. Das Token wird verworfen. Es landet nicht im Speicher des Durable Objects, nicht in Protokollen und nicht in Fehlermeldungen; Fehlertexte werden vor der Ausgabe von Tokens bereinigt.
3. **Start:** Der Server bekommt in seinen Startdaten nur den zufälligen Objektnamen und die Prüfsumme, kein Token. Dann:
   1. Er holt das Archiv mit seiner eigenen Rolle.
   2. Er prüft die Prüfsumme (Transport-Integrität: genau die Bytes, die GitHub für diesen Commit ausgeliefert hat).
   3. Er entpackt mit `--strip-components=1` (GitHub packt alles in einen Unterordner `owner-repo-sha/`).
   4. Er legt `BURSTDECK_COMMIT=<sha>` in die Umgebung des Jobs, weil `.git` im Archiv fehlt. Das gilt dann auch für öffentliche Jobs, damit Skripte überall dieselbe Quelle für die Version haben.
4. **Aufräumen:** `code/*` verfällt per Lifecycle-Regel nach 1 Tag. Abgebrochene Multipart-Uploads räumt die vorhandene Regel `abort-uploads` (1 Tag, für den ganzen Bucket) schon heute ab.

### Rechte, die dazukommen (Stack-Update)

- **Start-Rolle** (wird nur beim Freigeben benutzt, nicht die Beobachter-Rolle): `s3:PutObject` und `s3:AbortMultipartUpload` auf `code/*`. Kein Lesen, kein Löschen, kein Auflisten.
- **Server-Rolle:** `s3:GetObject` auf `code/*`, **kein `s3:ListBucket`**. Ohne den 128-Bit-Zufallsnamen findet ein Server fremde Archive nicht.
- **Bucket:** Lifecycle-Regel `code/` mit Ablauf nach 1 Tag.
- **Bestehende Installationen** brauchen ein Stack-Update. Die Einrichtungsprüfung erkennt das fehlende Recht und zeigt, wie man aktualisiert. Öffentliche Jobs laufen auch ohne Update weiter.

### Was es schon heute gibt (für die Prüfung)

- **Der Job läuft als eigener Nutzer `runner`,** ohne sudo und ohne Weg zum Metadaten-Dienst (iptables). Code im Job, auch eine kompromittierte Bibliothek, kommt also gar nicht an die Rechte des Servers. Nur der Setup-Befehl (z. B. `pip install`) läuft als root. Deshalb zusätzlich der Zufallsname.
- **Die Durable Objects haben auch im Gratis-Tarif 30 s CPU pro Anfrage.** Die 10 ms gelten nur für den vorderen Worker, der den Login prüft und weiterreicht (gemessen: rund 0,6 ms). Die Grenze, die zählt, sind die 50 Aufrufe nach außen. Daher 16-MB-Teile und 100 MB Obergrenze.

### Empfohlenes Token

Ein GitHub-Token vom Typ „Fine-grained“: nur dieses eine Repository, nur „Contents: Read“, Ablauf 1 Tag. Die Anleitung zeigt jeden Klick dafür.

### Grenzen, die in die Anleitung kommen

- Keine Git-Submodule und keine Git-LFS-Dateien: Im GitHub-Archiv stehen nur die Platzhalter.
- Höchstens 100 MB Code.
- Erst nur GitHub. Intern wird der Abruf so geschnitten (`fetchArchive(provider, repo, commit, token)`), dass GitLab oder Codeberg später leicht dazukommen.

## Bewusst verworfen

- **Weg B (der Server holt den Code selbst mit Token):** Einfacher, aber das Token stünde in den Startdaten des Servers. Die kann jeder mit Leserechten im AWS-Konto sehen, und sie bleiben, solange der Server lebt.
- **Weg C (kurzlebiger Download-Link von GitHub):** GitHubs Weiterleitung auf `codeload` enthält ein Kurzzeit-Token von wenigen Minuten. Das Pult könnte nur diesen Link an den Server geben, ohne neue S3-Rechte. Es ist trotzdem ein Zugangsnachweis in den Startdaten. Außerdem kann der Server länger als ein paar Minuten bis zum Abruf brauchen, dann ist der Link abgelaufen. Das ist zu knapp.
- **Token verschlüsselt im Pult speichern:** Das widerspricht „keine gespeicherten Schlüssel“.
- **GitHub App:** Das wäre die eleganteste Lösung ohne manuelles Token. Aber dafür braucht jede Installation eine eigene App, deren privater Schlüssel dauerhaft im Pult liegen müsste. Vielleicht später.

## Entschieden nach der ersten Prüfung

1. **Token:** nur im offenen Tab, mit Lösch-Knopf. Man gibt es nicht zweimal ein.
2. **Größe:** 16-MB-Teile, höchstens 100 MB. Grund sind die 50 Aufrufe nach außen, nicht die CPU.
3. **Fremde Archive:** Zufallsname plus kein `ListBucket` für den Server, statt Sitzungs-Tags.
4. **Anbieter:** erst nur GitHub, intern offen für weitere.

## Danach (eigene Entwürfe)

- **Eingabedateien:** Upload direkt aus dem Browser in `inputs/<run-id>/` über einen kurzlebigen Upload-Link. Auf dem Server liegen sie neben dem Code.
- **Secrets für Skripte:** heikler. Kommt zuletzt und bekommt einen eigenen Entwurf.
