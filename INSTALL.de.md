# Burstdeck installieren

[English version](INSTALL.md)

Burstdeck ist kein Dienst, bei dem du dich anmeldest. Du betreibst deine eigene Kopie: das Pult in deinem eigenen Cloudflare-Konto, die Server in deinem eigenen AWS-Konto. Niemand sonst sieht dein Pult oder kann dein AWS-Konto benutzen, auch Dreier Labs nicht.

**Dauer, geschätzt:** etwa 1 bis 1½ Stunden, wenn du noch keine Konten hast. Dazu kann Wartezeit kommen: AWS schaltet neue Konten manchmal erst nach einigen Stunden frei. Mit bestehenden Konten geht es schneller. Das ist einmalig: Danach startest du jeden Lauf mit ein paar Fingertipps. Von Hand, mit Rollen, Budget und Aufräumen, dauert schon ein einziger sicherer Lauf deutlich länger.

**Stand: 1.0.** Die Schritte sind vollständig und auf einem echten AWS-Konto getestet, aber erst wenige Leute sind sie durchgegangen. Wenn hier etwas nicht zu dem passt, was du siehst, melde es bitte: kontakt@burstdeck.dev oder ein Issue auf GitHub.

## Was du brauchst

- Ein **GitHub**-Konto (kostenlos). Dort liegen deine eigenen Skripte.
- Ein **Cloudflare**-Konto (der kostenlose Tarif reicht). Dort läuft dein Pult, hinter einem Login, durch den nur du kommst. Beim ersten Öffnen von Zero Trust (Schritt 2) verlangt Cloudflare auch für den Gratis-Tarif ein Zahlungsmittel; berechnet wird nichts.
- Ein **AWS**-Konto im **Paid plan**, mit Zahlungsmittel. Dort laufen die Server, und AWS rechnet direkt mit dir ab. Neue Kunden bekommen [bis zu 200 $ Startguthaben](https://aws.amazon.com/de/free/) (100 $ bei der Anmeldung, bis zu 100 $ mehr für erste Schritte, 12 Monate gültig). Wähl bei der Anmeldung den Paid plan oder wechsle vor Schritt 4 dorthin: Im Free plan sperrt AWS Spot und den OpenID-Connect-Anbieter, den Burstdeck braucht, der Stack würde scheitern. Das Guthaben bleibt erhalten und wird mit deiner Rechnung verrechnet. Burstdeck sieht dein Geld nie und speichert keine AWS-Zugangsschlüssel.

Eine Kommandozeile brauchst du nicht. Alles Folgende passiert auf den drei Webseiten.

## 1. Das Pult auf Cloudflare holen

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/maxim91136/burstdeck)

Der Knopf kopiert Burstdeck in ein Repository in deinem GitHub-Konto, und Cloudflare baut und startet es von dort. Lass den Namen `burstdeck` stehen.

Wenn das fertig ist, öffne **Workers & Pages → burstdeck**. Dort steht die Adresse deines Pults, etwa `https://burstdeck.DEIN-NAME.workers.dev`. Schreib sie dir auf: Das ist deine **Pult-Adresse**. Rufst du sie jetzt auf, zeigt sie „Panel is locked“. Das ist richtig so: Bis Schritt 2 bleibt das Pult verschlossen.

## 2. Öffne **Workers & Pages → burstdeck → Settings → Domains & Routes**. Wähle in der Zeile mit `workers.dev` **Enable Cloudflare Access**. Das Fenster zeigt zwei Werte, die du in Schritt 3 brauchst: `POLICY_AUD` (der **AUD Tag**) und `TEAM_DOMAIN`. Wähle dann **Manage Cloudflare Access** und achte darauf, dass die Policy nur deine eigene E-Mail-Adresse hineinlässt (**Allow**).
   - Gibt es den Knopf nicht? Dann von Hand: **Zero Trust → Access controls → Applications → Create new application → Self-hosted and private → Add public hostname**, mit deiner Pult-Adresse ohne `https://` und einer **Allow**-Policy für deine E-Mail-Adresse. Der **Application Audience (AUD) Tag** steht in der Anwendung unter **Additional settings**.
3. Leg von Hand, wie eben beschrieben, eine **zweite** Anwendung für dieselbe Adresse an, mit dem **Pfad** `/.well-known/*` und einer Policy mit der Aktion **Bypass** für **Everyone**. Dort liest AWS die öffentlichen Schlüssel deines Pults, ohne Login. Sonst ist nichts öffentlich.

Cloudflare benennt seine Menüs ab und zu um. Worauf es ankommt: eine Anwendung für die ganze Adresse, die nur dich hineinlässt, und eine für den Pfad `/.well-known/*`, die alle hineinlässt.

## 3. Dem Pult sagen, wer es ist

Unter **Workers & Pages → burstdeck → Settings → Variables and Secrets** legst du drei Variablen vom Typ **Text** an:

| Name | Wert |
|---|---|
| `PANEL_URL` | deine Pult-Adresse, zum Beispiel `https://burstdeck.DEIN-NAME.workers.dev`, ohne Schrägstrich am Ende |
| `ACCESS_TEAM` | dein Zero-Trust-Teamname oder die ganze `TEAM_DOMAIN` aus Schritt 2 |
| `ACCESS_AUD` | der AUD Tag aus Schritt 2 |

Speichern und neu veröffentlichen. Dann prüfen: `https://burstdeck.DEIN-NAME.workers.dev/api/health` muss `"ok":true` zeigen. Sonst nennt sie die Einstellung, die fehlt (`missing`) oder falsch geformt ist (`wrong`). Öffne deine Pult-Adresse: Cloudflare fragt nach dem Login, danach zeigt das Pult seine Einrichtung.

Freiwillig: Wenn das Pult unter einer eigenen Domain laufen soll, häng sie an den Worker und an dieselbe Access-Anwendung und trag sie in eine vierte Variable ein, `PANEL_ORIGINS` (zum Beispiel `https://pult.example.com`). `PANEL_URL` bleibt die `workers.dev`-Adresse: Das ist der Name, dem AWS vertraut.

## 4. Dein AWS-Konto verbinden

Die Einrichtung im Pult führt dich durch diesen Teil. Kurz gesagt:

1. **Burstdeck-Stack anlegen.** Lade die Vorlage aus der Einrichtung herunter, öffne CloudFormation in der AWS-Konsole, wähle **Create stack** und lade sie hoch. Trag deine Pult-Adresse genau so ein, wie die Einrichtung sie zeigt. Wähl die Regionen, in denen Server laufen dürfen (Vorgabe sind die 17 Regionen, die jedes AWS-Konto hat). Bei der Spot-Dienstrolle antwortest du nur dann mit *Yes*, wenn dieses Konto Spot noch nie benutzt hat. Bei „Show the other servers of this account“ antwortest du mit *Yes*, wenn du sie im Pult sehen willst, nur zum Anschauen.
2. **Monatsbudget mit Not-Aus.** Im selben Stack trägst du unter *Cost guard* einen Monatsbetrag in US-Dollar und eine Mail-Adresse für die Warnungen (50, 80, 100 %) ein. Das Budget zählt dein ganzes AWS-Konto. Bei 100 % sperrt AWS neue Burstdeck-Starts. Laufende Server enden mit ihrer eigenen Zeitgrenze.
   - **Stockholm (eu-north-1) und Osaka (ap-northeast-3):** Dort kennt CloudFormation keine Budgets. Der Stack lässt das Budget dann weg, statt zu scheitern. Leg es mit der kleinen Vorlage `burstdeck-budget.json` an (die Einrichtung verlinkt sie), in **us-east-1 (N. Virginia)**: Das Budget gilt fürs ganze Konto, die Region ist dafür egal.
   - **Budget im Pult ändern** (*PanelManagesBudget*): Vorgabe ist *No*, und das ist am sichersten: Dann kann nur du das Budget in AWS ändern. Mit *Yes* legt das Pult das Budget an und du kannst Betrag und Mail-Adresse im Pult ändern; ein höherer Betrag braucht dort langes Drücken. Aber AWS kennt für Budgets nur ein Schreibrecht: Damit könnte auch ein fehlerhaftes oder fremd bedientes Pult den Not-Aus aushebeln. Wer *Yes* wählt, stellt danach am besten wieder auf *No*.
3. **Verbindungszeile einfügen.** Wenn der Stack fertig ist, kopierst du **PanelConnection** aus dem Reiter **Outputs** und fügst sie in die Einrichtung ein.
4. **Einrichtungsprüfung starten.** Sie prüft alles, was ein erster Start braucht, mit einem Probelauf, der nichts startet.

Du kannst jede Zeile der Vorlagen lesen, bevor etwas angelegt wird, und alles mit einem Klick wieder löschen, indem du die Stacks löschst. Was angelegt wird und warum, erklärt das Pult unter **So funktioniert's**.

**Monatskosten:** Die Zahl oben im Pult (Kosten des ganzen Kontos diesen Monat, vor Guthaben) holt das Pult beim AWS-Kostendienst. Jede Abfrage kostet dort 1 Cent. Das Pult fragt nur, wenn du tippst, und höchstens alle 6 Stunden.

## 5. Dein erster Job

Öffne **Deine Jobs → Neuer Job** und tipp unter *Zum Ausprobieren* auf eines der fertigen Beispiele (zum Beispiel *π schätzen*), dann speichern. Preis holen, Höchstpreis ansehen, Klappe öffnen, roten Knopf halten. Ist der Lauf fertig, lädst du die Ergebnisse herunter. AWS löscht sie nach 30 Tagen aus deinem Speicher, wenn du beim Anlegen des Stacks keine andere Zahl gewählt hast (*Delete results after this many days*).

Für eigenen Code startest du mit [burstdeck-examples](https://github.com/maxim91136/burstdeck-examples): **Use this template**, `run.py` ändern und den Link unter **Neuer Job** einfügen. Das Repository darf öffentlich oder privat sein.

## Eingabedateien

Braucht dein Skript Daten, die nicht ins Git gehören, zum Beispiel eine Messreihe oder ein Modell, lädst du sie im Ticket hoch, nachdem du den Preis geholt hast: **Eingabedateien → Dateien wählen**.

- Auf dem Server liegen sie im Ordner `inputs/` neben deinem Code. Die Umgebungsvariable `BURSTDECK_INPUTS` zeigt auf den Ordner.
- **Grenzen:** höchstens 100 MB je Datei, 20 Dateien, zusammen 1 GB. Dateinamen nur aus Buchstaben ohne Umlaute, Ziffern, `.`, `_` und `-`.
- **Zeit:** Gib den Lauf innerhalb von 24 Stunden nach der Preisanfrage frei, danach verfällt sie. Nach 3 Tagen löscht AWS die Dateien aus deinem Bucket.
- **Nur lesbar:** Dein Skript kann die Dateien lesen, aber nicht ändern. Zum Ändern erst kopieren.
- **Größer?** Lade die Daten im Skript selbst herunter, zum Beispiel von einer Download-Adresse.
- **Gepackt?** Denk beim Plattenplatz ans Entpacken.
- Die Freigabe gilt genau für die Dateien im Ticket: Name, Größe und Prüfsumme. Der Server prüft jede Datei, bevor dein Skript startet.
- Liegt in deinem Repository schon ein Ordner `inputs/`, bricht der Lauf ab. Benenne ihn um.

Hast du Burstdeck vor dieser Funktion eingerichtet, aktualisier den Stack in CloudFormation mit der aktuellen Vorlage. Die Einrichtungsprüfung zeigt das unter *Eingabedateien*.

## Privater Code

Liegt dein Code in einem privaten Repository auf GitHub, hakst du unter **Neuer Job** *Privates Repository auf GitHub* an und fügst ein Token ein. So legst du es an:

1. Auf GitHub: **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. **Expiration:** 1 Tag (oder so kurz, wie es für dich passt).
3. **Repository access:** *Only select repositories*, nur das eine Repository.
4. **Permissions → Repository permissions → Contents:** *Read-only*. Sonst nichts.

Was mit dem Token passiert: Es bleibt nur im Speicher dieses Browser-Tabs, nicht im Browser-Speicher, nicht im Pult, nicht in AWS. Bei der Freigabe holt das Pult damit einmal genau die freigegebene Version als Archiv von GitHub und legt sie in deinen Ergebnis-Bucket, unter einem Namen, den niemand erraten kann. Der Server lädt nur dieses Archiv, prüft die Prüfsumme und packt es aus. Er sieht nie ein Token. AWS löscht das Archiv nach einem Tag.

Grenzen: nur GitHub, höchstens 100 MB, keine Submodule, kein Git LFS, kein `.git`-Ordner auf dem Server (die Version steht in `BURSTDECK_COMMIT`). Hast du Burstdeck vor dieser Funktion eingerichtet, aktualisier den Stack in CloudFormation mit der aktuellen Vorlage; die Einrichtungsprüfung zeigt das unter *Privater Code*.

## Einen Job weitergeben

Öffne bei einem Job **Bearbeiten → Job weitergeben** und kopiere den Link oder den Knopf für ein README. Wer ihn öffnet, bekommt das Formular im eigenen Pult ausgefüllt; von allein startet nichts. Im Link stehen die Adresse des Codes, Befehl, Installation, Größe und Zeitgrenze, deshalb gehören keine Passwörter in einen Befehl. Jobs aus privaten Repositories lassen sich so nicht weitergeben.

Umgekehrt gilt: Lies Befehl und Installation, bevor du einen Job aus einem fremden Link laufen lässt. Er liefe auf einem Server in deinem Konto.

## Gut zu wissen, bevor du anfängst

- **Code aus Git, in einer festen Version.** Öffentlich von jedem Git-Host, privat von GitHub (siehe oben). Eingabedateien bis 100 MB je Datei (siehe oben). Noch keine Geheimnisse für deine Skripte.
- **Neue AWS-Konten haben kleine Kontingente.** Oft am Anfang nur wenige Kerne. Das Pult sagt dir das vor einem Start und verlinkt die Seite, auf der du AWS um mehr bittest. Das kann Stunden dauern.
- **Spot kann zurückgeholt werden.** Spot-Server nutzen ungenutzte Rechenkapazität von AWS und sind deshalb oft viel billiger, aber AWS kann sie mit zwei Minuten Vorwarnung zurückholen. Burstdeck sichert dann sofort die Ergebnisse.
- **Keine GPUs, keine Dauerserver, nur AWS.**
- **Cloudflare-Tarif:** Das Pult ist für den kostenlosen Tarif gebaut. Hast du Workers Paid, kannst du in den Einstellungen des Workers die CPU-Zeit pro Aufruf begrenzen (2000 ms reichen gut), als Schutz gegen eine Endlosschleife.
- **Updates:** Cloudflare baut dein Pult neu, sobald sich deine Kopie auf GitHub ändert. Für eine neue Burstdeck-Version synchronisierst du deine Kopie auf GitHub mit diesem Repository.

## Burstdeck wieder entfernen

Lösch beide Stacks in CloudFormation. Der Bucket mit den Ergebnissen bleibt absichtlich bestehen, damit kein Ergebnis aus Versehen verloren geht (jede Datei verschwindet trotzdem nach ihren 30 Tagen oder der Zahl, die du gewählt hast): Leer und lösch ihn selbst in S3, wenn du ihn nicht mehr brauchst. Dann löschst du in Cloudflare den Worker und die beiden Access-Anwendungen, und auf GitHub deine Kopie.
