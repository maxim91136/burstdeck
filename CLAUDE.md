# CLAUDE.md – Burstdeck

Dieses Repo ist öffentlich. Alles hier kann jeder lesen: keine Schlüssel, keine Konto-IDs, keine Adressen, nichts Privates, keine internen Inhalte.

## Zu Sitzungsbeginn

- `git fetch` und auf den neuesten Stand von `main` gehen. Nur `main` zählt; alte Branches nicht als aktuellen Stand lesen.
- Weitere Arbeitsregeln für dieses Projekt, die der Inhaber bereitstellt, gelten zusätzlich.

## Projekt

Burstdeck: Rechenläufe in der eigenen AWS-Cloud per Fingertipp starten. Preis vorher, Freigabe nötig, Selbstlöschung danach, ohne gespeicherte Schlüssel. Das Produkt ist englisch; Antworten an den Inhaber auf Deutsch.

- Sicherheit vor Bequemlichkeit: kein Weg, der Admin-Schlüssel oder dauerhafte Zugangsdaten verlangt (GitHub OIDC statt Schlüssel).
- Kosten nie überraschend: Höchstbetrag vor jedem Start, jede Zahl mit Stand.
- Kein Server startet ohne ausdrückliche Freigabe.
- Tests gehören dazu und laufen vor jedem Push. Nie erzwingen (`--force`).
