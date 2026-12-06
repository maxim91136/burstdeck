# Budget leichter einrichten und im Pult ändern – Entwurf

Stand 06.12.2026, Fassung 3 nach der zweiten Prüfung durch Gemini. Es ist noch nichts gebaut. Was Fassung 3 gegenüber Fassung 2 ändert, steht am Ende.

## Worum es geht

Heute legt man das Monatsbudget mit Not-Aus als zweiten Stack an (`burstdeck-budget.json`), und ändern geht nur in AWS. Für Neulinge ist das ein Schritt mehr; wer das Budget öfter anpasst, will das im Pult tun.

Zwei getrennte Ziele:

1. **Einrichtung:** Der Not-Aus soll für möglichst viele mit dem ersten Stack da sein, ohne dass das Pult ihn anfassen kann.
2. **Komfort:** Wer will, darf das Budget im Pult ändern, mit klarer Warnung, was das kostet an Schutz.

## Was Fassung 1 falsch hatte (nach Gemini)

Fassung 1 behauptete, das Pult könne den Not-Aus nicht abschwächen, weil es `DeleteBudgetAction` nicht bekommt. Das stimmt nicht. AWS kennt für Budgets nur ein Schreibrecht, `budgets:ModifyBudget`, und das deckt Anlegen, Ändern und Löschen ab (CreateBudget, UpdateBudget und DeleteBudget verlangen alle `budgets:ModifyBudget`, Service Authorization Reference). Ein Pult mit diesem Recht kann den Betrag beliebig hochsetzen oder das Budget samt Not-Aus löschen. Die Klappe im Pult schützt nur vor dem eigenen Vertippen, nicht vor einem fehlerhaften oder fremd bedienten Pult.

Außerdem war „bei der Einrichtung Yes, danach No“ für Neulinge *mehr* Arbeit (zweimal CloudFormation), und die meisten würden es auf Yes lassen.

## Teil 1: Budget im Haupt-Stack, wo AWS das kann

Gemini schlug vor, das Budget ganz in den Haupt-Stack zu legen, weil CloudFormation Budgets in jeder Region anbiete. **Das stimmt nicht**, und deshalb gab es den zweiten Stack:

Geprüft mit den Ressourcen-Schemata, die AWS pro Region für CloudFormation veröffentlicht (wie sie cfn-lint 1.61.0 mitliefert). `AWS::Budgets::Budget` und `AWS::Budgets::BudgetsAction` gibt es dort in diesen der 17 Standard-Regionen:

- **ja:** us-east-1, us-east-2, us-west-1, us-west-2, ca-central-1, sa-east-1, eu-central-1, eu-west-1, eu-west-2, eu-west-3, ap-south-1, ap-northeast-1, ap-northeast-2, ap-southeast-1, ap-southeast-2
- **nein:** **eu-north-1 (Stockholm)**, ap-northeast-3 (Osaka), dazu fast alle neueren Zusatzregionen

Ein Haupt-Stack mit festem Budget würde in Stockholm beim Anlegen scheitern.

Deshalb:

- Der Haupt-Stack bekommt zwei Felder: `MonthlyBudgetUsd` (0 = kein Budget hier) und `BudgetEmail`.
- Eine Bedingung `CanBudgetHere` prüft die Region gegen die Liste oben (`Fn::Or` über `Fn::Equals` mit `AWS::Region`). Nur wenn die Region passt **und** ein Betrag gesetzt ist, legt der Stack Budget, Warnungen (50, 80, 100 %) und Not-Aus an. Sonst legt er nichts an und scheitert nicht.
- Ein Output `BudgetHere` sagt `yes` oder `no-region`. Die Einrichtung im Pult liest das (es steht in der PanelConnection-Zeile) und zeigt dann:
  - `yes`: nichts weiter zu tun.
  - `no-region`: „In dieser Region legt CloudFormation kein Budget an. Leg es mit der kleinen Budget-Vorlage an, in **us-east-1** (N. Virginia). Das Budget gilt fürs ganze Konto, die Region ist dafür egal.“
- Die Liste der Regionen wird in den Tests gegen dieselben AWS-Schemata geprüft, damit sie nicht veraltet.
- So hat jeder mit Standard-Region nach **einem** Stack einen Not-Aus, den das Pult nicht anfassen kann.

## Teil 2: Budget im Pult ändern, als bewusster Komfort-Schalter

Neuer Parameter `PanelManagesBudget` (Yes/No, **Vorgabe No**). Der Text im Stack sagt ehrlich:

> „Yes: Das Pult darf den Betrag und die Warn-Adresse dieses einen Budgets ändern. Damit kann ein fehlerhaftes oder fremd bedientes Pult auch den Not-Aus aushebeln (Betrag hochsetzen oder Budget löschen). Nur wählen, wenn du das Budget oft änderst.“

Nur bei Yes bekommt die Beobachter-Rolle (Control):

- `budgets:ModifyBudget`, `budgets:ViewBudget` nur auf `budget/${AWS::StackName}-monthly`.
- `budgets:TagResource` und `budgets:ListTagsForResource` auf dasselbe Budget (Merker, ob das Pult es angelegt hat).
- `budgets:CreateBudgetAction` auf `budget/${AWS::StackName}-monthly/action/*` und `iam:PassRole` nur auf `${AWS::StackName}-budget-action` mit `iam:PassedToService = budgets.amazonaws.com`, falls das Pult das Budget anlegt (Regionen ohne CloudFormation-Budget).
- Das Lesen der Aktionen (`DescribeBudgetActionsForBudget`) hat die Rolle schon heute; das Pult prüft damit nach dem Anlegen, ob der Not-Aus wirklich dranhängt.
- Kein `aws-portal:*`: abgekündigt. Scheitert ein älteres Konto trotzdem, liegt es am Schalter „IAM-Zugriff auf Abrechnung“ in den Kontoeinstellungen; die Fehlermeldung nennt ihn.

Im Pult, nur bei Yes:

- Betrag ändern. Erhöhen mit Klappe und Knopf halten, alter und neuer Betrag im Klartext.
- Warn-Adresse ändern (über die Empfänger-Aufrufe von AWS Budgets).
- Fehlt das Budget (Region ohne CloudFormation-Budget), kann das Pult es samt Not-Aus anlegen, statt der kleinen Vorlage.
- Dauerhafter Hinweis: „Budget-Verwaltung ist an. Damit kann das Pult den Not-Aus aushebeln. Für mehr Schutz im Stack wieder auf No stellen.“
- Ein Budget aus dem Haupt-Stack oder dem Budget-Stack ändert das Pult nicht: CloudFormation würde es beim nächsten Update zurücksetzen. Dann steht dort: „Dieses Budget gehört zu einem Stack. Ändere den Betrag dort.“ Ändern geht nur für Budgets mit dem Merker `burstdeck:created-by = panel`.

Bei No: wie heute, das Pult zeigt das Budget nur an.

## Für alle sichtbar, nicht nur in der Anleitung

- Das Budget zählt das ganze AWS-Konto, nicht nur Burstdeck.
- AWS rechnet Kosten mit Verzögerung nach (mehrere Stunden); der Not-Aus greift nicht auf die Minute.
- Bei 100 % startet kein neuer Burstdeck-Server. Laufende enden mit ihrer eigenen Zeitgrenze.
- Direkte Mail-Empfänger brauchen laut Gemini keine Bestätigung (die gäbe es nur über SNS). Wird beim ersten echten Test geprüft; der bisherige Satz „AWS schickt zuerst eine Bestätigungsmail“ in der Anleitung wird danach korrigiert oder bleibt.

## Bestehende Installationen

- Wer den Budget-Stack hat, behält ihn. Das Stack-Update fragt nach Betrag; mit 0 legt der Haupt-Stack kein zweites Budget an.
- Achtung beim Namen: Haupt-Stack und Budget-Stack würden dasselbe Budget `${Stack}-monthly` anlegen. Die Einrichtung sagt deshalb: Betrag im Haupt-Stack nur setzen, wenn es noch kein Budget gibt.

## Offene Punkte für den ersten echten Test

1. Haupt-Stack mit Budget in einer Standard-Region (zum Beispiel eu-central-1) und ohne in eu-north-1.
2. Pult legt Budget samt Not-Aus an (Region ohne CloudFormation-Budget), prüft danach den Not-Aus.
3. Mail-Bestätigung ja oder nein.
4. Ein Konto, bei dem der Schalter „IAM-Zugriff auf Abrechnung“ aus ist: Meldung prüfen.

## Was ich bewusst weglasse

- Kein Löschen des Budgets aus dem Pult (das Recht hätte es bei Yes, der Code bietet es nicht an).
- Kein Ändern oder Entfernen des Not-Aus aus dem Pult.
- Keine weiteren Budgets.

## Fassung 3: nach der zweiten Prüfung durch Gemini

Gemini bestätigt die Regionsliste (cfn-lint). Übernommen:

1. **`Fn::Or` nimmt höchstens 10 Bedingungen.** 15 Regionen in einem `Fn::Or` lehnt CloudFormation als Formatfehler ab. Deshalb zwei benannte Bedingungen (`BudgetRegionsA` mit 8, `BudgetRegionsB` mit 7 Regionen) und `CanBudgetHere = Or(A, B)`. Kein Mapping: `Fn::FindInMap` scheitert in Regionen, die im Mapping fehlen. Ein Test prüft jede Bedingung auf höchstens 10 Glieder.
2. **Die beiden Schalter widersprechen sich nicht mehr.** Das Stack-Budget entsteht nur bei `CanBudgetHere` **und** Betrag > 0 **und** Mail-Adresse gesetzt **und** `PanelManagesBudget = No`. Bei *Yes* lässt der Stack das Budget weg und gibt Betrag und Adresse als Vorschlag in der PanelConnection-Zeile weiter; die Einrichtung im Pult legt es mit einem Tipp an, mit Merker. So gibt es nie ein Stack-Budget, das das Pult ändern soll und nicht darf.
3. **Betrag ohne Mail-Adresse** fängt eine `Rules`-Sektion ab, bevor der Stack startet: „Wenn MonthlyBudgetUsd nicht 0 ist, muss BudgetEmail ausgefüllt sein.“ Zusätzlich steht die Adresse in der Bedingung, falls die Regel umgangen wird.
4. **Drei Zustände statt zwei** im Output `BudgetHere`: `stack` (der Stack verwaltet das Budget), `skipped` (die Region könnte es, aber Betrag 0 oder Pult verwaltet), `unsupported-region` (nur dann der Hinweis auf us-east-1 oder das Anlegen im Pult).
5. **Schreibrechte nicht auf der Beobachter-Rolle.** Die Rolle, die bei jedem Laden des Pults angenommen wird, behält nur Leserechte. Bei *Yes* legt der Stack eine eigene kleine Rolle `${Stack}-budget-admin` an (gleiche Vertrauensregel wie die anderen Rollen, nur das Pult). Das Pult nimmt sie nur für das Anlegen oder Ändern des Budgets an. Das schützt nicht vor einem fremd bedienten Pult, aber kein Lesepfad hat aus Versehen Schreibrechte.
