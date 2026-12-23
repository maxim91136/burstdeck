// The long explanation on the panel: everything Burstdeck does in your AWS account, in plain words.
// Written to be read by people who are not cloud experts, and to serve as the source for the audio guide.
// Rule for this file: nothing here may promise more than the code does. If the code changes, this changes.

export const GUIDE = {
  de: [
    {
      h: "Was ist Burstdeck?",
      p: [
        "Burstdeck mietet für dich einen großen Rechner bei Amazon Web Services (AWS), für genau eine Aufgabe und nur so lange, wie sie dauert. Danach löscht sich der Rechner selbst. Du bezahlst AWS direkt, über dein eigenes Konto. Burstdeck selbst sieht dein Geld nie.",
        "Gedacht ist es für Leute mit eigenen Skripten: Auswertungen, Simulationen, Rendering, Suchen. Für Webseiten oder Dauerserver ist Burstdeck nicht gedacht.",
      ],
    },
    {
      h: "Was in deinem AWS-Konto angelegt wird",
      p: [
        "Die Einrichtung ist eine CloudFormation-Vorlage. Das ist ein Bauplan, den AWS selbst ausführt. Du siehst vor dem Anlegen jede Zeile und kannst alles mit einem Klick wieder löschen. Das Monatsbudget ist Teil davon. Nur in Stockholm und Osaka kennt CloudFormation keine Budgets: Dort legst du es mit einer zweiten, kleinen Vorlage in N. Virginia an, es gilt trotzdem für das ganze Konto. Die Einrichtungsprüfung im Pult zeigt dir, ob es mit Not-Aus aktiv ist.",
        "Angelegt werden: zwei eng begrenzte Rollen (eine zum Starten, eine zum Beobachten und Löschen), eine Rolle für die Server selbst, ein privater, verschlüsselter Speicher für Ergebnisse, ein Monatsbudget mit Not-Aus und die Verbindung zu deinem Pult. In jeder erlaubten Region legt das Pult beim ersten Mal eine geschlossene Firewall-Gruppe an.",
        "Wenn du den Stack löschst, verschwindet alles, was er angelegt hat, bis auf den Ergebnisspeicher. Den behält AWS absichtlich, damit keine Ergebnisse aus Versehen verloren gehen. Ihn löschst du bei Bedarf selbst, ebenso die Firewall-Gruppen „…-closed“, die das Pult angelegt hat. Sie kosten nichts und lassen nichts herein.",
      ],
    },
    {
      h: "Wer darf was, und warum keine AWS-Zugangsschlüssel gespeichert sind",
      p: [
        "Es sind keine AWS-Zugangsschlüssel gespeichert, die man stehlen könnte. Das Pult hat nur seinen eigenen Signierschlüssel. Damit unterschreibt es für jeden Schritt ein Token, das 5 Minuten gilt. AWS prüft die Unterschrift und gibt dafür Rechte für höchstens 15 Minuten.",
        "Die Start-Rolle darf nur das, was du gerade freigegeben hast: genau diesen Lauf, genau diesen Servertyp, genau diese Region. Sie darf nur Servertypen aus dem Katalog starten, nur mit dem offiziellen Ubuntu, nur mit begrenzter Festplatte und nur hinter der geschlossenen Firewall. Sie kann keinen Server löschen, nichts lesen und keine Rechte ändern.",
        "Die Beobachter-Rolle darf Preise, Kontingente, Kosten, das Budget und die Ergebnisse lesen, Server in den erlaubten Regionen auflisten, je Region eine geschlossene Firewall-Gruppe anlegen, für die Einrichtungsprüfung die eigenen Rollen ansehen und nur Burstdeck-Server beenden. Sie kann keinen Server starten und keine Firewall öffnen.",
        "Die Server selbst dürfen in deinem Speicher nur Ergebnisse ablegen und Code und Eingabedateien lesen, deren genauen Namen sie kennen. Dein Skript selbst bekommt gar keine AWS-Rechte. Von außen kommt niemand auf sie: Es gibt keinen SSH-Zugang und keinen offenen Port.",
      ],
    },
    {
      h: "Woher die Preise kommen",
      p: [
        "Bevor du etwas freigibst, liest das Pult die aktuellen Preise direkt bei AWS: die offizielle Preisliste für normale Server und die Spot-Preise der letzten Minuten. Jeder Preis zeigt, wann er gelesen wurde.",
        "Der Höchstpreis rechnet immer zu deinen Gunsten vorsichtig: höchster Stundenpreis mal volle Laufzeit, dazu Festplatte und öffentliche IP-Adresse, aufgerundet. Läuft der Server kürzer, zahlst du weniger, denn AWS rechnet sekundengenau ab.",
        "Nicht enthalten sind: Daten, die AWS verlassen oder zwischen Regionen wandern, das Aufbewahren der Ergebnisse nach dem Lauf und Steuern. Das sind bei normalen Aufgaben meist Cent-Beträge, aber das Pult zeigt nichts, was es nicht sicher weiß.",
        "Ein Preis gilt 10 Minuten. Danach holt das Pult einen neuen, bevor du freigeben kannst.",
      ],
    },
    {
      h: "Regionen: wo es am günstigsten ist",
      p: [
        "Derselbe Server kostet je nach Region unterschiedlich viel. Bei jeder Anfrage vergleicht das Pult alle Regionen, die du bei der Einrichtung erlaubt hast (ab Werk die 17, die jedes AWS-Konto hat), und wählt die günstigste vor, in der dein Kontingent noch reicht. Die günstigsten siehst du mit ihrem genauen Preis und kannst mit einem Tipp wechseln. Bei den übrigen zeigt das Pult, ab welchem Betrag sie liegen: Sie sind nachweislich teurer.",
        "Vorgewählt ist immer das Günstigste, entschieden wird aber von dir: Im Job kannst du statt „automatisch“ ein genaues Modell wählen, und vor dem Start kannst du Region und Markt wechseln. Gründe gibt es genug, etwa Arbeitsspeicher, ARM oder x86 oder der Ort deiner Daten.",
        "Deine Ergebnisse landen immer im Speicher deiner Heimatregion, egal wo gerechnet wurde. Der Weg dorthin kostet je nach Region ein paar Cent pro GB und ist im Höchstpreis nicht enthalten.",
        "Wenn deine Daten die EU nicht verlassen sollen, erlaubst du bei der Einrichtung nur EU-Regionen. Dann kann die Start-Rolle gar nicht woanders starten. Das prüft AWS selbst, nicht nur das Pult.",
      ],
    },
    {
      h: "Budget und Not-Aus",
      p: [
        "Das Monatsbudget zählt alles, was dein AWS-Konto kostet, nicht nur Burstdeck. Wenn du dort schon andere Dinge laufen hast, setze das Budget entsprechend höher.",
        "Bei 100 % hängt AWS eine Sperre an die Start-Rolle: Kein neuer Server kann mehr starten. Laufende Server rechnen bis zu ihrer eigenen Zeitgrenze weiter und löschen sich dann.",
        "AWS aktualisiert die Kostendaten nur einige Male am Tag. Das Budget ist deshalb ein Sicherheitsnetz mit Verzögerung. Die eigentliche Grenze für jeden Lauf ist der Höchstpreis, den du vor dem Start siehst.",
      ],
    },
    {
      h: "Warnungen per E-Mail",
      p: [
        "Bei 50, 80 und 100 % deines Budgets schickt dir AWS Budgets eine E-Mail. Die kommt direkt von AWS, nicht von Burstdeck. Deine Adresse trägst du selbst bei AWS ein, sie steht nur in deinem AWS-Konto und in der Verbindungszeile deines eigenen Pults.",
        "Wichtig: AWS schickt zuerst eine Bestätigungsmail von einer @aws.com-Adresse. Erst wenn du den Link darin anklickst, kommen die Warnungen an. Der Not-Aus selbst funktioniert auch ohne Mail.",
      ],
    },
    {
      h: "Zeitgrenze und Selbstlöschung",
      p: [
        "Das Erste, was ein Server tut, ist, sich seine eigene Abschaltung zu stellen: nach der Zeitgrenze des Jobs, höchstens 72 Stunden. Beim Abschalten wird er gelöscht, samt Festplatte.",
        "Zusätzlich schaut das Pult alle 5 Minuten nach: Überzieht ein Server seine Zeit um mehr als 15 Minuten oder meldet er sich 20 Minuten lang nicht, beendet das Pult ihn. Burstdeck-Server, die zu keinem Lauf gehören, werden nach einer Stunde beendet.",
        "Die Ergebnisse sichert der Server alle 5 Minuten, kurz vor der Zeitgrenze und beim Abschalten. In deinem Speicher bleiben sie 30 Tage, wenn du bei der Einrichtung keine andere Zahl gewählt hast. Danach löscht AWS sie.",
      ],
    },
    {
      h: "Zwei Märkte: normal oder Spot",
      p: [
        "AWS verkauft Rechenzeit auf zwei Märkten. Normal heißt: fester Listenpreis, der Server läuft sicher bis zum Ende. Spot heißt: AWS verkauft gerade ungenutzte Rechenkapazität zum Tagespreis, oft deutlich günstiger. Bei jeder Anfrage zeigt das Pult beide Preise nebeneinander, und du wechselst mit einem Tipp.",
        "Spot-Server sind übrige Kapazität bei AWS und oft deutlich günstiger. Dafür kann AWS sie mit zwei Minuten Vorwarnung zurückholen. Burstdeck sichert dann sofort die Ergebnisse. Der Lauf endet als „unterbrochen“.",
        "Der Spot-Preis, den du freigibst, ist auch die Obergrenze bei AWS. Steigt der Marktpreis darüber, startet der Server gar nicht erst oder wird beendet. Mehr als freigegeben zahlst du nicht.",
      ],
    },
    {
      h: "Was Burstdeck nicht kann",
      p: [
        "Nur AWS, vorerst. Nur Code aus einem Git-Repository in einer festen Version: öffentlich von jedem Git-Anbieter, privat von GitHub. Keine Dauerserver, kein Zugang von außen, keine GPUs im Katalog.",
        "Neue AWS-Konten haben oft ein kleines Kontingent an Prozessorkernen. Große Server brauchen dann erst eine Erhöhung bei AWS, und die kann Stunden dauern. Das Pult sagt dir das vor dem Start und verlinkt die richtige Seite.",
      ],
    },
  ],
  en: [
    {
      h: "What is Burstdeck?",
      p: [
        "Burstdeck rents a big computer for you at Amazon Web Services (AWS), for exactly one job and only as long as it takes. Then the computer deletes itself. You pay AWS directly, through your own account. Burstdeck never touches your money.",
        "It is made for people with their own scripts: analyses, simulations, rendering, searches. It is not made for websites or servers that run all the time.",
      ],
    },
    {
      h: "What is created in your AWS account",
      p: [
        "Setup is a CloudFormation template: a blueprint that AWS itself carries out. You can read every line before it is created, and delete all of it with one click. The monthly budget is part of it. Only Stockholm and Osaka have no budgets in CloudFormation: there you create it with a second, small template in N. Virginia, and it still covers the whole account. The setup check in the panel shows whether it is active with its emergency stop.",
        "It creates two narrow roles (one to start, one to watch and delete), a role for the servers themselves, a private encrypted bucket for results, a monthly budget with an emergency stop, and the link to your panel. In each allowed region the panel creates a closed firewall group the first time it is needed.",
        "Deleting the stack removes everything it created except the results bucket. AWS keeps it on purpose, so no results are lost by accident. Delete it yourself when you no longer need it, along with the “…-closed” firewall groups the panel created. They cost nothing and let nothing in.",
      ],
    },
    {
      h: "Who may do what, and why no AWS access keys are stored",
      p: [
        "No AWS access keys are stored that could be stolen. The panel has only its own signing key. With it, for each step the panel signs a token that is valid for 5 minutes. AWS checks the signature and grants rights for at most 15 minutes.",
        "The start role can only do what you just approved: this run, this server type, this region. It can only start catalog types, only official Ubuntu, only with a limited disk and only behind the closed firewall. It cannot delete a server, read anything or change any rights.",
        "The watch role can read prices, quotas, costs, the budget and the results, list servers in the allowed regions, create one closed firewall group per region, look at its own roles for the setup check, and end Burstdeck servers only. It cannot start a server or open a firewall.",
        "The servers can only store results in your bucket and read code and input files whose exact name they know. Your script itself gets no AWS rights at all. Nobody gets in from outside: there is no SSH and no open port.",
      ],
    },
    {
      h: "Where the prices come from",
      p: [
        "Before you approve anything, the panel reads current prices straight from AWS: the official price list for regular servers and the Spot prices of the last minutes. Every price shows when it was read.",
        "The maximum is always cautious in your favour: the highest hourly price times the full time limit, plus disk and public IP address, rounded up. If the server finishes sooner you pay less, because AWS bills by the second.",
        "Not included: data leaving AWS or moving between regions, keeping results after the run, and taxes. For normal jobs these are usually cents, but the panel never shows what it cannot know for sure.",
        "A price is valid for 10 minutes. After that the panel gets a fresh one before you can approve.",
      ],
    },
    {
      h: "Regions: where it is cheapest",
      p: [
        "The same server costs different amounts in different regions. For each request the panel compares every region you allowed during setup (by default the 17 every AWS account has) and preselects the cheapest one where your quota still has room. You see the cheapest ones with their exact price and can switch with one tap. For the rest the panel shows the amount they start from: they are provably dearer.",
        "The cheapest is always preselected, but you decide: in a job you can pick an exact model instead of “automatic”, and before the start you can switch region and market. There are good reasons to, such as memory, ARM or x86, or where your data should be.",
        "Your results always go to the bucket in your home region, wherever the job ran. Getting them there costs a few cents per GB depending on the region, and is not part of the maximum price.",
        "If your data must stay in the EU, allow only EU regions during setup. Then the start role cannot start anywhere else. AWS itself enforces that, not just the panel.",
      ],
    },
    {
      h: "Budget and emergency stop",
      p: [
        "The monthly budget counts everything your AWS account costs, not only Burstdeck. If you already run other things there, set the budget higher to match.",
        "At 100 % AWS attaches a block to the start role: no new server can start. Running servers keep going until their own time limit and then delete themselves.",
        "AWS updates cost data only a few times a day, so the budget is a safety net with a delay. The real limit for each run is the maximum price you see before it starts.",
      ],
    },
    {
      h: "Email alerts",
      p: [
        "At 50, 80 and 100 % of your budget, AWS Budgets sends you an email. It comes from AWS, not from Burstdeck. You enter your address at AWS yourself; it is kept only in your AWS account and in the connection line of your own panel.",
        "Important: AWS first sends a confirmation email from an @aws.com address. Alerts only arrive after you click the link in it. The emergency stop works without any email.",
      ],
    },
    {
      h: "Time limit and self-deletion",
      p: [
        "The first thing a server does is schedule its own shutdown: at the job's time limit, 72 hours at most. Shutting down deletes it, disk included.",
        "On top of that the panel checks every 5 minutes: a server more than 15 minutes over its limit, or silent for 20 minutes, is ended by the panel. Burstdeck servers that belong to no run are ended after an hour.",
        "The server saves its results every 5 minutes, shortly before the time limit and when it shuts down.",
      ],
    },
    {
      h: "Two markets: normal or Spot",
      p: [
        "AWS sells computing time on two markets. Normal means a fixed list price, and the server runs to the end for sure. Spot means AWS sells computing capacity that is unused right now at the day's price, often much cheaper. For every request the panel shows both prices side by side, and you switch with one tap.",
        "Spot servers are spare capacity at AWS and often much cheaper. In return AWS can take them back with two minutes' notice. Burstdeck then saves the results right away, and the run ends as interrupted.",
        "The Spot price you approve is also the cap at AWS. If the market price goes above it, the server does not start or is ended. You never pay more than you approved.",
      ],
    },
    {
      h: "What Burstdeck cannot do",
      p: [
        "Only AWS, for now. Only code from a Git repository at a fixed version: public from any Git host, private from GitHub. No servers that run all the time, no access from outside, no GPUs in the catalog.",
        "New AWS accounts often have a small quota of processor cores. Big servers then need an increase from AWS first, which can take hours. The panel tells you before the start and links the right page.",
      ],
    },
  ],
};

/** Region names people recognise. Codes not listed here are shown as they are. */
export const REGION_NAMES = {
  de: {
    "eu-central-1": "Frankfurt", "eu-central-2": "Zürich", "eu-west-1": "Irland", "eu-west-2": "London", "eu-west-3": "Paris",
    "eu-north-1": "Stockholm", "eu-south-1": "Mailand", "eu-south-2": "Spanien",
    "us-east-1": "Virginia", "us-east-2": "Ohio", "us-west-1": "Kalifornien", "us-west-2": "Oregon",
    "ca-central-1": "Kanada", "ap-south-1": "Mumbai", "ap-northeast-1": "Tokio", "ap-southeast-1": "Singapur", "ap-southeast-2": "Sydney", "sa-east-1": "São Paulo", "ap-northeast-2": "Seoul", "ap-northeast-3": "Osaka",
  },
  en: {
    "eu-central-1": "Frankfurt", "eu-central-2": "Zurich", "eu-west-1": "Ireland", "eu-west-2": "London", "eu-west-3": "Paris",
    "eu-north-1": "Stockholm", "eu-south-1": "Milan", "eu-south-2": "Spain",
    "us-east-1": "N. Virginia", "us-east-2": "Ohio", "us-west-1": "N. California", "us-west-2": "Oregon",
    "ca-central-1": "Canada", "ap-south-1": "Mumbai", "ap-northeast-1": "Tokyo", "ap-southeast-1": "Singapore", "ap-southeast-2": "Sydney", "sa-east-1": "São Paulo", "ap-northeast-2": "Seoul", "ap-northeast-3": "Osaka",
  },
};
