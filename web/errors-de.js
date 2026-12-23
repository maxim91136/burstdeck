// The panel answers in English (logs, the API, the English page). This turns each of its messages into German
// for the German page. A test takes every message out of the panel's code and checks that one rule here fits
// it, so a new English message without a German one fails the tests instead of showing up in English.
// Captures: (.+?) for anything the panel fills in; the German text puts them back.

const R = (re, de) => [new RegExp(`^${re}$`, "s"), de];

const RULES = [
  // ----- connecting and AWS -----
  R("This does not look like the PanelConnection output of the Burstdeck stack \\(check: (.+?)\\)\\.", (m) => `Das sieht nicht nach der Zeile PanelConnection aus den Ausgaben des Burstdeck-Stacks aus (prüfen: ${m[1]}).`),
  R("Your AWS organization blocks this with a service control policy \\(common on new accounts, especially for Spot\\)\\. See the guide, section 'Organization blocks'\\.", "Deine AWS-Organisation verbietet das mit einer Service Control Policy (häufig bei neuen Konten, besonders für Spot). Siehe Anleitung, Abschnitt „Organisation blockiert“."),
  R("AWS refused: a permission is missing\\. Run the setup check\\. \\((.+?)\\)", (m) => `AWS hat abgelehnt: Ein Recht fehlt. Starte die Einrichtungsprüfung. (${m[1]})`),
  R("AWS could not verify the panel\\. Check that the stack's PanelUrl is exactly this panel's address and that /\\.well-known/ is reachable without login\\.", "AWS konnte das Pult nicht prüfen. Prüfe, ob PanelUrl im Stack genau die Adresse dieses Pults ist und ob /.well-known/ ohne Login erreichbar ist."),
  R("Your AWS vCPU quota is too small for this server\\. Request more at (\\S+) \\(approval can take hours\\)\\.", (m) => `Dein vCPU-Kontingent bei AWS ist für diesen Server zu klein. Mehr beantragen: ${m[1]} (die Freigabe kann Stunden dauern).`),
  R("AWS has no free capacity for this server type right now\\. Try another type or later\\.", "AWS hat für diesen Servertyp gerade keine freie Kapazität. Versuch einen anderen Typ oder später."),
  R("The Spot price rose above the approved maximum\\. Request a new quote\\.", "Der Spot-Preis ist über das freigegebene Maximum gestiegen. Hol einen neuen Preis."),
  R("Spot needs its service role once per account\\. Update the Burstdeck stack with 'Create the Spot service role' = Yes\\.", "Spot braucht einmal je Konto seine Dienstrolle. Aktualisier den Burstdeck-Stack mit „Create the Spot service role“ = Yes."),
  R("This AWS account is not fully activated yet\\. Finish the sign-up in the AWS console\\.", "Dieses AWS-Konto ist noch nicht ganz freigeschaltet. Schließ die Anmeldung in der AWS-Konsole ab."),
  R("AWS: (.+?): (.*)", (m) => `AWS meldet: ${m[1]}: ${m[2]}`),
  R("PANEL_URL is not set\\.?", "PANEL_URL ist nicht gesetzt."),
  R("Connect your AWS account first\\.", "Verbinde zuerst dein AWS-Konto."),
  R("There is no default network \\(VPC\\) in (.+?)\\. Create one in the VPC console there \\(Actions → Create default VPC\\), or remove (.+?) from the stack's regions\\.", (m) => `In ${m[1]} gibt es kein Standardnetz (VPC). Leg dort in der VPC-Konsole eins an (Actions → Create default VPC) oder nimm ${m[2]} aus den Regionen des Stacks.`),

  // ----- jobs and prices -----
  R("The recipe has problems\\.", "Der Job hat Fehler."),
  R("No such recipe\\.", "Diesen Job gibt es nicht."),
  R("No such run\\.", "Diesen Lauf gibt es nicht."),
  R("This recipe has a run that is not finished\\.", "Dieser Job hat einen Lauf, der noch nicht fertig ist."),
  R("This recipe already has a run waiting or running\\.", "Dieser Job hat schon einen Lauf, der wartet oder läuft."),
  R("This needs (.+?) vCPU, (.+?) are in use by Burstdeck in (.+?) and your (.+?) quota there is (.+?)\\. Request more at (\\S+) \\(approval can take hours\\)\\.", (m) => `Das braucht ${m[1]} vCPU, ${m[2]} belegt Burstdeck schon in ${m[3]}, und dein Kontingent für ${m[4] === "spot" ? "Spot" : "normale Server"} dort ist ${m[5]}. Mehr beantragen: ${m[6]} (die Freigabe kann Stunden dauern).`),
  R("market: one of (.+?)\\.", (m) => `Markt: eins von ${m[1]}.`),
  R("(.+?) is not one of the regions allowed in your stack\\.", (m) => `${m[1]} gehört nicht zu den Regionen, die dein Stack erlaubt.`),
  R("AWS returned no price in any allowed region \\((.+)\\)\\. Without a price there is no start\\.", (m) => `AWS hat in keiner erlaubten Region einen Preis genannt (${m[1]}). Ohne Preis kein Start.`),
  R("AWS returned no price for (.+?) \\((.+?)\\) in (.+?)\\. Pick another region\\.", (m) => `AWS nennt keinen Preis für ${m[1]} (${m[2] === "spot" ? "Spot" : "normal"}) in ${m[3]}. Wähl eine andere Region.`),
  R("Only a waiting request can get a new quote\\.", "Nur eine wartende Anfrage bekommt einen neuen Preis."),
  R("This run is not finished\\. Reject or stop it first\\.", "Dieser Lauf ist noch nicht fertig. Lehne ihn zuerst ab oder stoppe ihn."),
  R("Only a waiting request can be rejected\\.", "Nur eine wartende Anfrage kann abgelehnt werden."),
  R("This run is (.+?); only a waiting request can be approved\\.", (m) => `Dieser Lauf ist im Zustand „${m[1]}“; freigeben lässt sich nur eine wartende Anfrage.`),
  R("What you approved is not what is waiting\\. Reload and look again\\.", "Was du freigegeben hast, ist nicht das, was wartet. Lad neu und schau noch einmal."),
  R("The price is older than 10 minutes\\. Get a new quote first\\.", "Der Preis ist älter als 10 Minuten. Hol zuerst einen neuen."),
  R("Only a starting or running server can be stopped\\.", "Stoppen geht nur bei einem Server, der startet oder läuft."),
  R("Ask for results or log\\.", "Frag nach Ergebnis oder Protokoll."),
  R("dry run (?:unexpectedly started a server|started a server: this must not happen)", "Der Probelauf hat einen Server gestartet. Das darf nicht passieren: bitte melden."),

  // ----- private code and GitHub -----
  R("This job comes from a private repository: a GitHub token is needed to fetch its code\\.", "Dieser Job kommt aus einem privaten Repository: Für den Code braucht das Pult ein GitHub-Token."),
  R("A GitHub token is needed to start a job from a private repository\\.", "Für einen Job aus einem privaten Repository braucht das Pult ein GitHub-Token."),
  R("The code is larger than (.+?) MB\\. Large data belongs in input files, not in the repository\\.", (m) => `Der Code ist größer als ${m[1]} MB. Große Daten gehören in Eingabedateien, nicht ins Repository.`),
  R("Your Burstdeck stack is older than private code: update it in CloudFormation with the current template \\(setup check, section 'Update'\\)\\.", "Dein Burstdeck-Stack ist älter als privater Code: Aktualisier ihn in CloudFormation mit der aktuellen Vorlage (Einrichtungsprüfung, Abschnitt „Aktualisieren“)."),
  R("GitHub could not be reached\\.", "GitHub ist nicht erreichbar."),
  R("GitHub rejected the token\\. It may have expired; create a new one\\.", "GitHub hat das Token abgelehnt. Vielleicht ist es abgelaufen; leg ein neues an."),
  R("GitHub does not show this repository with this token\\. Check the address and that the token may read this repository \\(Contents: Read\\)\\.", "GitHub zeigt dieses Repository mit diesem Token nicht. Prüf die Adresse und ob das Token dieses Repository lesen darf (Contents: Read)."),
  R("GitHub does not show this commit with this token\\.", "GitHub zeigt diese Version mit diesem Token nicht."),
  R("GitHub answered with HTTP (.+?) instead of a download\\.", (m) => `GitHub hat mit HTTP ${m[1]} statt mit einem Download geantwortet.`),
  R("GitHub answered with HTTP (.+?)\\.", (m) => `GitHub hat mit HTTP ${m[1]} geantwortet.`),
  R("Private repositories work on github\\.com only(?:, for example (.+))?\\.?", (m) => `Private Repositorys gehen nur auf github.com${m[1] ? `, zum Beispiel ${m[1]}` : ""}.`),
  R("That does not look like a GitHub token \\(it starts with github_pat_ or ghp_\\)\\.", "Das sieht nicht nach einem GitHub-Token aus (es beginnt mit github_pat_ oder ghp_)."),
  R("The repository is empty or has no default branch\\.", "Das Repository ist leer oder hat keinen Standard-Branch."),
  R("GitHub returned no commit for the default branch\\.", "GitHub hat für den Standard-Branch keine Version genannt."),
  R("Only a full commit hash can be fetched, never a branch\\.", "Geholt wird nur eine volle Version (Commit-Hash), nie ein Branch."),
  R("GitHub sent an unusable download address\\.", "GitHub hat eine unbrauchbare Download-Adresse geschickt."),
  R("GitHub sent the download to an unexpected address\\.", "GitHub hat den Download an eine unerwartete Adresse geschickt."),
  R("The download from GitHub failed\\.", "Der Download von GitHub ist fehlgeschlagen."),
  R("The download from GitHub answered with HTTP (.+?)\\.", (m) => `Der Download von GitHub hat mit HTTP ${m[1]} geantwortet.`),

  // ----- public repositories -----
  R("The repository could not be reached\\.", "Das Repository ist nicht erreichbar."),
  R("This repository is not public, or the address is wrong\\. Burstdeck can only use code anyone can open without logging in\\.", "Dieses Repository ist nicht öffentlich, oder die Adresse stimmt nicht. Ohne Häkchen bei „Privates Repository“ nutzt Burstdeck nur Code, den jeder ohne Login öffnen kann."),
  R("The repository answered with HTTP (.+?)\\.", (m) => `Das Repository hat mit HTTP ${m[1]} geantwortet.`),
  R("That does not look like a public https Git address, for example (.+)", (m) => `Das sieht nicht nach einer öffentlichen https-Git-Adresse aus, zum Beispiel ${m[1]}`),

  // ----- input files -----
  R("Files can only be added while the run waits for approval\\.", "Dateien lassen sich nur hinzufügen, solange der Lauf auf Freigabe wartet."),
  R("Files can only be removed while the run waits for approval\\.", "Dateien lassen sich nur entfernen, solange der Lauf auf Freigabe wartet."),
  R("Another file is uploading\\. Files go one after the other\\.", "Gerade lädt eine andere Datei hoch. Die Dateien gehen nacheinander."),
  R("(.+?) is larger than announced or than (.+?) MB\\.", (m) => `${m[1]} ist größer als angekündigt oder als ${m[2]} MB.`),
  R("Your Burstdeck stack is older than input files: update it in CloudFormation with the current template\\.", "Dein Burstdeck-Stack ist älter als Eingabedateien: Aktualisier ihn in CloudFormation mit der aktuellen Vorlage."),
  R("(.+?) arrived incomplete \\((.+?) of (.+?) bytes\\)\\. Upload it again\\.", (m) => `${m[1]} kam unvollständig an (${m[2]} von ${m[3]} Bytes). Lad sie noch einmal hoch.`),
  R("The run is no longer waiting; the file was removed again\\.", "Der Lauf wartet nicht mehr; die Datei wurde wieder entfernt."),
  R("No file (.*?) in this run\\.", (m) => `In diesem Lauf gibt es keine Datei ${m[1]}.`.replace("  ", " ")),
  R("A file is still uploading\\. Approve when it is done\\.", "Eine Datei lädt noch hoch. Gib frei, wenn sie fertig ist."),
  R("(.+?) was uploaded more than (.+?) hours ago and may be deleted before the server fetches it\\. Remove it and upload it again\\.", (m) => `${m[1]} wurde vor mehr als ${m[2]} Stunden hochgeladen und ist vielleicht gelöscht, bevor der Server sie holt. Entfern sie und lad sie neu hoch.`),
  R("Code and files need a disk of at least (.+?) GB; this job has (.+?) GB\\. Set a larger disk in the job and get a new price\\.", (m) => `Code und Dateien brauchen mindestens ${m[1]} GB Platte, dieser Job hat ${m[2]} GB. Stell im Job eine größere Platte ein und hol einen neuen Preis.`),
  R("Input file (.+?) is no longer in your bucket\\. Remove it and upload it again\\.", (m) => `Die Eingabedatei ${m[1]} ist nicht mehr in deinem Bucket. Entfern sie und lad sie neu hoch.`),
  R("\"(.+?)\" is not a usable file name: letters, digits, \\. _ - only, no folder\\. For example: (.+)", (m) => `„${m[1]}“ geht als Dateiname nicht: nur Buchstaben ohne Umlaute, Ziffern, Punkt, Unterstrich und Bindestrich, kein Ordner. Zum Beispiel: ${m[2]}`),
  R("(.+?) has (.+?)\\. At most (.+?) MB per file\\.", (m) => `${m[1]} hat ${m[2]}. Höchstens ${m[3]} MB je Datei.`),
  R("(.+?) is empty\\.", (m) => `${m[1]} ist leer.`),
  R("That would be (\\d+) files\\. At most (.+?) per run\\.", (m) => `Das wären ${m[1]} Dateien. Höchstens ${m[2]} je Lauf.`),
  R("That would be (.+?) together\\. At most (.+?) GB per run\\.", (m) => `Das wären zusammen ${m[1]}. Höchstens ${m[2]} GB je Lauf.`),
  R("Invalid file name\\.", "Ungültiger Dateiname."),
  R("Send the file as application/octet-stream\\.", "Die Datei muss als application/octet-stream kommen."),
  R("The file size is missing\\.", "Die Dateigröße fehlt."),

  // ----- the job form -----
  R("Unknown field \"(.+?)\"\\.", (m) => `Unbekanntes Feld „${m[1]}“.`),
  R("id: lowercase letters, digits and dashes, up to 40 characters\\.", "Kennung: Kleinbuchstaben, Ziffern und Bindestriche, höchstens 40 Zeichen."),
  R("name: a single line of plain text\\.", "Name: eine Zeile einfacher Text."),
  R("repo: an https Git URL without user, password, port or query\\.", "Code: eine https-Git-Adresse ohne Benutzer, Passwort, Port oder Parameter."),
  R("private: true or false\\.", "Privat: ja oder nein."),
  R("fromLink: true or false\\.", "Aus einem Link: ja oder nein."),
  R("private: private repositories work on github\\.com only, for example (.+)", (m) => `Privat: Private Repositorys gehen nur auf github.com, zum Beispiel ${m[1]}`),
  R("commit: the full commit hash \\(40 or 64 hex characters\\)\\. Branch names are not allowed, so you approve exactly the code that runs\\.", "Version: der volle Commit-Hash (40 oder 64 Hex-Zeichen). Branch-Namen gehen nicht, damit du genau den Code freigibst, der läuft."),
  R("setup: plain text, up to (.+?) characters\\.", (m) => `Vorbereitung: einfacher Text, höchstens ${m[1]} Zeichen.`),
  R("run: required, plain text, up to (.+?) characters\\.", (m) => `Befehl: nötig, einfacher Text, höchstens ${m[1]} Zeichen.`),
  R("workdir: a relative folder inside the repository\\.", "Arbeitsordner: ein relativer Ordner im Repository."),
  R("outputs: 1 to (.+?) relative paths or globs inside the working folder\\.", (m) => `Ergebnisse: 1 bis ${m[1]} relative Pfade oder Muster im Arbeitsordner.`),
  R("progressFile: a relative file path\\.", "Fortschrittsdatei: ein relativer Dateipfad."),
  R("type: not in the catalog \\((.+?)\\)\\.", (m) => `Servertyp: nicht im Katalog (${m[1]}).`),
  R("hours: a whole number from 1 to (.+?)\\.", (m) => `Stunden: eine ganze Zahl von 1 bis ${m[1]}.`),
  R("diskGiB: a whole number from (.+?) to (.+?)\\.", (m) => `Platte: eine ganze Zahl von ${m[1]} bis ${m[2]}.`),

  // ----- the panel itself -----
  R("Missing panel header\\.", "Die Anfrage kam nicht von der Seite des Pults."),
  R("Wrong origin\\.", "Falsche Herkunft der Anfrage."),
  R("Request too large\\.", "Die Anfrage ist zu groß."),
  R("Invalid JSON\\.", "Ungültige Daten (JSON)."),
  R("Send JSON\\.", "Die Anfrage muss JSON sein."),
  R("Access keys unavailable\\.?", "Die Schlüssel von Cloudflare Access sind nicht erreichbar."),
  R("Panel is locked: Cloudflare Access is not configured\\.", "Das Pult ist gesperrt: Cloudflare Access ist nicht eingerichtet."),
  R("No Access token\\.", "Kein Login-Nachweis von Cloudflare Access."),
  R("Malformed Access token\\.", "Der Login-Nachweis von Cloudflare Access ist beschädigt."),
  R("Access token: (wrong algorithm|unknown key|bad signature|wrong issuer|wrong audience)\\.", (m) => `Login-Nachweis von Cloudflare Access: ${{ "wrong algorithm": "falsches Verfahren", "unknown key": "unbekannter Schlüssel", "bad signature": "Signatur stimmt nicht", "wrong issuer": "falscher Aussteller", "wrong audience": "falsche Anwendung (AUD)" }[m[1]]}.`),
  R("Access token expired\\.", "Der Login-Nachweis von Cloudflare Access ist abgelaufen. Lad die Seite neu."),

  // ----- from the server itself (why a job ended) -----
  R("checked-out commit differs from the approved one", "Die geholte Version ist nicht die freigegebene."),
  R("commit not found in the repository", "Die Version gibt es im Repository nicht."),
  R("could not fetch input file (.+)", (m) => `Die Eingabedatei ${m[1]} ließ sich nicht holen.`),
  R("could not fetch the list of input files", "Die Liste der Eingabedateien ließ sich nicht holen."),
  R("could not fetch the private code from the bucket", "Der private Code ließ sich nicht aus dem Bucket holen."),
  R("could not fetch the repository", "Das Repository ließ sich nicht holen."),
  R("could not hand the job to the job user", "Der Job ließ sich nicht an den Job-Benutzer übergeben."),
  R("could not isolate the job from instance credentials", "Der Job ließ sich nicht von den Zugangsdaten des Servers abschirmen."),
  R("could not protect the input files", "Die Eingabedateien ließen sich nicht schützen."),
  R("could not unpack the private code", "Der private Code ließ sich nicht entpacken."),
  R("input file (.+?) does not match its checksum", (m) => `Die Eingabedatei ${m[1]} passt nicht zu ihrer Prüfsumme.`),
  R("setup command failed", "Die Vorbereitung ist fehlgeschlagen. Details im Protokoll."),
  R("setup created something called inputs; uploaded files go there", "Die Vorbereitung hat etwas namens inputs angelegt; dorthin kommen die hochgeladenen Dateien."),
  R("the list of input files does not match its checksum", "Die Liste der Eingabedateien passt nicht zu ihrer Prüfsumme."),
  R("the list of input files is not valid", "Die Liste der Eingabedateien ist ungültig."),
  R("the private code does not match its checksum", "Der private Code passt nicht zu seiner Prüfsumme."),
  R("the repository already has something called inputs; rename it, uploaded files go there", "Im Repository gibt es schon etwas namens inputs. Benenne es um; dorthin kommen die hochgeladenen Dateien."),
  R("workdir does not exist at this commit", "Den Arbeitsordner gibt es in dieser Version nicht."),
  R("job exited with code (.+)", (m) => `Der Job hat mit Code ${m[1]} aufgehört. Details im Protokoll.`),
  R("The files of this run are no longer in your bucket\\. AWS deletes them after the number of days set in your stack \\(30 unless you changed it\\)\\.", "Die Dateien dieses Laufs liegen nicht mehr in deinem Speicher. AWS löscht sie nach der Zahl von Tagen, die in deinem Stack steht (30, wenn du nichts geändert hast)."),
  R("stopped from outside", "Von außen gestoppt."),
  R("AWS reclaimed the Spot server", "AWS hat den Spot-Server zurückgeholt."),
  R("hard limit of (.+?) minutes reached", (m) => `Die feste Grenze von ${m[1]} Minuten ist erreicht.`),
  R("The server is gone without a final report\\. Check the log in S3\\.", "Der Server ist ohne Abschlussmeldung weg. Schau ins Protokoll im Bucket."),

  // ----- the budget -----
  R("There already is a budget\\. Change it instead\\.", "Es gibt schon ein Budget. Ändere es stattdessen."),
  R("The budget was created, but AWS does not show the emergency stop on it\\. Run the setup check\\.", "Das Budget ist angelegt, aber AWS zeigt den Not-Aus daran nicht. Starte die Einrichtungsprüfung."),
  R("There is no budget yet\\. Create it first\\.", "Es gibt noch kein Budget. Leg es zuerst an."),
  R("This budget belongs to a CloudFormation stack\\. Change the amount there, or the next stack update would undo it\\.", "Dieses Budget gehört zu einem CloudFormation-Stack. Ändere den Betrag dort, sonst macht das nächste Stack-Update es rückgängig."),
  R("Raising the budget needs the same confirmation as a start\\.", "Ein höheres Budget braucht dieselbe Bestätigung wie ein Start."),
  R("The panel may not change the budget\\. That needs PanelManagesBudget = Yes in the stack\\.", "Das Pult darf das Budget nicht ändern. Dafür braucht es im Stack PanelManagesBudget = Yes."),
  R("The budget: a number of US dollars from 1 to 100000\\.", "Budget: eine Zahl in US-Dollar von 1 bis 100000."),
  R("The alert email does not look like an email address\\.", "Die Adresse für die Warnungen sieht nicht nach einer E-Mail-Adresse aus."),

  // ----- setup check -----
  R("Missing: no budget yet\\. Create it in the panel, card Budget\\.", "Fehlt: noch kein Budget. Leg es im Pult an, Karte „Budget“."),
  R("Missing: CloudFormation has no budgets in this region\\. Create the budget with the small budget template in us-east-1 \\(N\\. Virginia\\); it counts the whole account\\.", "Fehlt: CloudFormation kennt in dieser Region keine Budgets. Leg das Budget mit der kleinen Budget-Vorlage in us-east-1 (N. Virginia) an; es zählt das ganze Konto."),
  R("Missing: no budget yet\\. Set a monthly amount and email in the stack \\(update it\\), or use the small budget template\\.", "Fehlt: noch kein Budget. Trag im Stack einen Monatsbetrag und eine Mail-Adresse ein (Stack aktualisieren) oder nimm die kleine Budget-Vorlage."),
  R("On: the panel can change the budget, and so could a faulty or misused panel\\. For more protection set PanelManagesBudget = No in the stack\\.", "An: Das Pult kann das Budget ändern, und damit auch ein fehlerhaftes oder fremd bedientes Pult. Für mehr Schutz im Stack PanelManagesBudget = No setzen."),
  R("Off: only you in AWS can change the budget\\.", "Aus: Nur du kannst das Budget in AWS ändern."),
  R("Paste the PanelConnection line from the stack's Outputs\\.", "Füg die Zeile PanelConnection aus den Ausgaben des Stacks ein."),
  R("Results in (.+?)\\. Servers may run in: (.+)", (m) => `Ergebnisse in ${m[1]}. Server dürfen laufen in: ${m[2]}`),
  R("AWS accepts the panel's token \\(no keys stored\\)\\.", "AWS akzeptiert das Token des Pults (keine Schlüssel gespeichert)."),
  R("(.+?) \\(closed: nothing inbound\\)", (m) => `${m[1]} (zu: nichts kommt herein)`),
  R("0 vCPU on-demand: request more at (\\S+)", (m) => `0 vCPU für normale Server: mehr beantragen unter ${m[1]}`),
  R("(.+?) vCPU on-demand, (.+?) vCPU Spot", (m) => `${m[1]} vCPU normal, ${m[2]} vCPU Spot`),
  R("A start would succeed \\(tested as a dry run, nothing was started\\)\\.", "Ein Start würde klappen (als Probelauf getestet, nichts wurde gestartet)."),
  R("Missing: no budget \"(.+?)\" yet\\. Create it with burstdeck-budget\\.json, or in the AWS Budgets console \\(see the guide\\)\\.", (m) => `Fehlt: noch kein Budget „${m[1]}“. Leg es mit burstdeck-budget.json oder in der AWS-Budgets-Konsole an (siehe Anleitung).`),
  R("(.+?) USD per month; at 100 % AWS blocks new starts automatically\\.", (m) => `${m[1]} USD im Monat; bei 100 % sperrt AWS neue Starts von selbst.`),
  R("Missing: the budget exists \\((.+?) USD\\) but has no automatic stop for (.+?)\\.", (m) => `Fehlt: Das Budget gibt es (${m[1]} USD), aber ohne automatischen Stopp für ${m[2]}.`),
  R("Missing\\. Only needed for Spot: update the stack with 'Create the Spot service role' = Yes\\.", "Fehlt. Nur für Spot nötig: Aktualisier den Stack mit „Create the Spot service role“ = Yes."),
  R("Missing\\. Only needed for private repositories: update the stack in CloudFormation with the current template\\.", "Fehlt. Nur für private Repositorys nötig: Aktualisier den Stack in CloudFormation mit der aktuellen Vorlage."),
  R("Missing\\. Only needed for input files: update the stack in CloudFormation with the current template\\.", "Fehlt. Nur für Eingabedateien nötig: Aktualisier den Stack in CloudFormation mit der aktuellen Vorlage."),
  R("The (start|control) role can do more than it should: (.+)", (m) => `Die ${m[1] === "start" ? "Start-Rolle" : "Beobachter-Rolle"} darf mehr, als sie soll: ${m[2]}`),
  R("ok", "ok"),
];

/** German for a message of the panel; unknown messages stay as they are. */
export function deMessage(msg) {
  const text = String(msg ?? "");
  for (const [re, de] of RULES) {
    const m = text.match(re);
    if (m) return typeof de === "function" ? de(m) : de;
  }
  return text;
}
