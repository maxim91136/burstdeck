# Burstdeck installieren

[English version](INSTALL.md)

Burstdeck ist kein Dienst, bei dem du dich anmeldest. Du betreibst deine eigene Kopie: das Pult in deinem eigenen Cloudflare-Konto, die Server in deinem eigenen AWS-Konto. Niemand sonst sieht dein Pult oder kann dein AWS-Konto benutzen, auch wir nicht.

**Stand: Beta.** Die Schritte sind vollständig, aber erst wenige Leute sind sie durchgegangen. Wenn hier etwas nicht zu dem passt, was du siehst, sag uns bitte Bescheid: kontakt@burstdeck.dev oder ein Issue auf GitHub.

## Was du brauchst

- Ein **GitHub**-Konto (kostenlos). Dort liegen deine eigenen Skripte.
- Ein **Cloudflare**-Konto (der kostenlose Tarif reicht). Dort läuft dein Pult, hinter einem Login, durch den nur du kommst. Beim ersten Öffnen von Zero Trust (Schritt 2) verlangt Cloudflare auch für den Gratis-Tarif ein Zahlungsmittel; berechnet wird nichts.
- Ein **AWS**-Konto im **Paid plan**, mit Zahlungsmittel. Dort laufen die Server, und AWS rechnet direkt mit dir ab. Neue Kunden bekommen [bis zu 200 $ Startguthaben](https://aws.amazon.com/de/free/) (100 $ bei der Anmeldung, bis zu 100 $ mehr für erste Schritte, 12 Monate gültig). Wähl bei der Anmeldung den Paid plan oder wechsle vor Schritt 4 dorthin: Im Free plan sperrt AWS Spot und den OpenID-Connect-Anbieter, den Burstdeck braucht, der Stack würde scheitern. Das Guthaben bleibt erhalten und wird mit deiner Rechnung verrechnet. Burstdeck sieht dein Geld nie und speichert keine AWS-Zugangsschlüssel.

Eine Kommandozeile brauchst du nicht. Alles Folgende passiert auf den drei Webseiten.

## 1. Das Pult auf Cloudflare holen

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/maxim91136/burstdeck)

Der Knopf kopiert Burstdeck in ein Repository in deinem GitHub-Konto, und Cloudflare baut und startet es von dort. Lass den Namen `burstdeck` stehen.

Wenn das fertig ist, öffne **Workers & Pages → burstdeck**. Dort steht die Adresse deines Pults, etwa `https://burstdeck.DEIN-NAME.workers.dev`. Schreib sie dir auf: Das ist deine **Pult-Adresse**. Rufst du sie jetzt auf, zeigt sie „Panel is locked“. Das ist richtig so: Bis Schritt 2 bleibt das Pult verschlossen.

## 2. Das Pult mit Cloudflare Access verschließen

Cloudflare Access setzt einen Login vor das Pult. Das Pult prüft den Login zusätzlich selbst und bleibt ohne ihn zu.

1. Öffne in Cloudflare **Zero Trust**. Beim ersten Mal wählst du einen **Teamnamen** und den **Free**-Tarif (bis zu 50 Nutzer). Cloudflare verlangt dabei auch für den Gratis-Tarif ein Zahlungsmittel; berechnet wird nichts. Schreib dir den Teamnamen auf.
2. Geh zu **Access → Applications → Add an application → Self-hosted**.
   - Domain: deine Pult-Adresse ohne `https://`.
   - Policy: **Allow**, bei **Emails** deine eigene E-Mail-Adresse.
   - Speichern. Dann die Anwendung noch einmal öffnen und ihren **Application Audience (AUD) Tag** kopieren.
3. Leg eine **zweite** Self-hosted-Anwendung für dieselbe Domain an, mit dem **Pfad** `/.well-known/*` und einer Policy mit der Aktion **Bypass** für **Everyone**. Dort liest AWS die öffentlichen Schlüssel deines Pults, ohne Login. Sonst ist nichts öffentlich.

## 3. Dem Pult sagen, wer es ist

Unter **Workers & Pages → burstdeck → Settings → Variables and Secrets** legst du drei Variablen vom Typ **Text** an:

| Name | Wert |
|---|---|
| `PANEL_URL` | deine Pult-Adresse, zum Beispiel `https://burstdeck.DEIN-NAME.workers.dev`, ohne Schrägstrich am Ende |
| `ACCESS_TEAM` | dein Zero-Trust-Teamname |
| `ACCESS_AUD` | der AUD Tag aus Schritt 2 |

Speichern und neu veröffentlichen. Dann prüfen: `https://burstdeck.DEIN-NAME.workers.dev/api/health` muss `"ok":true` zeigen. Öffne deine Pult-Adresse: Cloudflare fragt nach dem Login, danach zeigt das Pult seine Einrichtung.

Freiwillig: Wenn das Pult unter einer eigenen Domain laufen soll, häng sie an den Worker und an dieselbe Access-Anwendung und trag sie in eine vierte Variable ein, `PANEL_ORIGINS` (zum Beispiel `https://pult.example.com`). `PANEL_URL` bleibt die `workers.dev`-Adresse: Das ist der Name, dem AWS vertraut.

## 4. Dein AWS-Konto verbinden

Die Einrichtung im Pult führt dich durch diesen Teil. Kurz gesagt:

1. **Burstdeck-Stack anlegen.** Lade die Vorlage aus der Einrichtung herunter, öffne CloudFormation in der AWS-Konsole, wähle **Create stack** und lade sie hoch. Trag deine Pult-Adresse genau so ein, wie die Einrichtung sie zeigt. Wähl die Regionen, in denen Server laufen dürfen (Vorgabe sind die 17 Regionen, die jedes AWS-Konto hat). Bei der Spot-Dienstrolle antwortest du nur dann mit *Yes*, wenn dieses Konto Spot noch nie benutzt hat. Bei „Show the other servers of this account“ antwortest du mit *Yes*, wenn du sie im Pult sehen willst, nur zum Anschauen.
2. **Monatsbudget anlegen.** Leg einen zweiten Stack aus `burstdeck-budget.json` an (die Einrichtung verlinkt sie). Das Budget zählt dein ganzes AWS-Konto. Bei 100 % sperrt AWS neue Burstdeck-Starts. Laufende Server enden mit ihrer eigenen Zeitgrenze. AWS schickt zuerst eine Bestätigungsmail: Klick auf den Link darin, sonst kommen keine Warnungen an.
3. **Verbindungszeile einfügen.** Wenn der Stack fertig ist, kopierst du **PanelConnection** aus dem Reiter **Outputs** und fügst sie in die Einrichtung ein.
4. **Einrichtungsprüfung starten.** Sie prüft alles, was ein erster Start braucht, mit einem Probelauf, der nichts startet.

Du kannst jede Zeile der Vorlagen lesen, bevor etwas angelegt wird, und alles mit einem Klick wieder löschen, indem du die Stacks löschst. Was angelegt wird und warum, erklärt das Pult unter **So funktioniert's**.

## 5. Dein erster Job

Öffne **Deine Jobs → Neuer Job** und tipp unter *Zum Ausprobieren* auf eines der fertigen Beispiele (zum Beispiel *π schätzen*), dann speichern. Preis holen, Höchstpreis ansehen, Klappe öffnen, roten Knopf halten. Ist der Lauf fertig, lädst du die Ergebnisse herunter.

Für eigenen Code startest du mit [burstdeck-examples](https://github.com/maxim91136/burstdeck-examples): **Use this template**, das Repository öffentlich lassen, `run.py` ändern und den Link unter **Neuer Job** einfügen.

## Gut zu wissen, bevor du anfängst

- **Nur öffentlicher Code.** Burstdeck holt dein Skript aus einem öffentlichen Git-Repository, in einer festen Version. Noch keine privaten Repositorys, keine Geheimnisse, keine hochgeladenen Eingabedateien.
- **Neue AWS-Konten haben kleine Kontingente.** Oft am Anfang nur wenige Kerne. Das Pult sagt dir das vor einem Start und verlinkt die Seite, auf der du AWS um mehr bittest. Das kann Stunden dauern.
- **Spot kann zurückgeholt werden.** Spot-Server nutzen ungenutzte Rechenkapazität von AWS und sind deshalb oft viel billiger, aber AWS kann sie mit zwei Minuten Vorwarnung zurückholen. Burstdeck sichert dann sofort die Ergebnisse.
- **Keine GPUs, keine Dauerserver, nur AWS.**
- **Cloudflare-Tarif:** Das Pult ist für den kostenlosen Tarif gebaut. Hast du Workers Paid, kannst du in den Einstellungen des Workers die CPU-Zeit pro Aufruf begrenzen (2000 ms reichen gut), als Schutz gegen eine Endlosschleife.
- **Updates:** Cloudflare baut dein Pult neu, sobald sich deine Kopie auf GitHub ändert. Für eine neue Burstdeck-Version synchronisierst du deine Kopie auf GitHub mit diesem Repository.

## Burstdeck wieder entfernen

Lösch beide Stacks in CloudFormation. Der Bucket mit den Ergebnissen bleibt absichtlich bestehen, damit kein Ergebnis aus Versehen verloren geht: Leer und lösch ihn selbst in S3, wenn du ihn nicht mehr brauchst. Dann löschst du in Cloudflare den Worker und die beiden Access-Anwendungen, und auf GitHub deine Kopie.
