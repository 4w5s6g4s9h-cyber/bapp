# Productiehandboek

## Canonieke omgeving

De enige ondersteunde productieomgeving is de eigen Cloudflare Worker:

<https://bapp.grandcappu.com>

Cloudflare Access bewaakt de toegang met een policy op één e-mailadres. De tracker blijft local-first: transacties, portefeuillestanden, instellingen en back-ups worden niet door de applicatieserver opgeslagen. Browseropslag is origin-gebonden; de productie-app deelt daarom geen data met localhost, `file://`, de voormalige Codex Sites-origin of de oude GitHub Pages-origin. Een verhuizing naar deze origin vraagt dus eenmalig een export en import van de JSON-back-up.

## Publicatieketen

Een productieversie moet aan alle volgende voorwaarden voldoen:

1. De bron staat in GitHub en de te publiceren commit is exact herleidbaar.
2. De snelle regressie- en publicatiecontrole slaagt.
3. De browsermatrix slaagt in Chromium, Firefox en WebKit.
4. De reproduceerbare Sites-build slaagt en bevat exact de 17 goedgekeurde trackerbestanden.
5. Het artifact bevat het Sites-serverentrypoint en de actuele hostingmetadata.
6. Pas daarna wordt van dezelfde commit gepubliceerd: `npm run deploy` vanaf de gemergede commit, of de `Deploy`-workflow in GitHub Actions.

Rechtstreeks publiceren vanuit een niet-gepushte werkmap is niet toegestaan. Tokens, tijdelijke publicatiearchieven en financiële exports horen nooit in Git of in blijvende configuratie.

## Beveiligingsgrenzen

De publieke `/tracker/`-route bevat zelf geen direct onderschepbare statische bestanden: de 17 allowlistbestanden zijn als tekst in de Sites-worker gebundeld en iedere trackerresponse krijgt daar haar headers. Eén projectgestuurde configuratie levert daarnaast dezelfde beveiligingsheaders via de statische-assetregels als tweede verdedigingslaag voor overige assets:

- CSP met een gesloten standaard, expliciete koersproviders en `frame-ancestors 'none'`;
- `X-Content-Type-Options: nosniff`;
- `Referrer-Policy: no-referrer`;
- HSTS voor uitsluitend HTTPS na de eerste beveiligde verbinding;
- een beperkende `Permissions-Policy`;
- anti-framing en same-origin resource-/openerbeleid;
- `X-Robots-Tag: noindex, nofollow, noarchive`;
- `no-store` voor navigatie- en HTML-responses.

De headercontrole beschermt niet tegen een gecompromitteerd apparaat, browserprofiel of toegelaten same-origin script. `localStorage` en JSON-back-ups blijven onversleutelde financiële data.

## Releasecontrole

Voor iedere release:

1. Download vanuit de canonieke app een actuele JSON-back-up en voer periodiek een herstelproef in een apart browserprofiel uit.
2. Draai `npm run build:sites` en daarna de volledige browsermatrix.
3. Controleer dat alleen bedoelde bronbestanden zijn gewijzigd.
4. Publiceer via een pull request; de drie CI-controles moeten groen zijn.
5. Maak en publiceer de Sites-versie uitsluitend van de gemergede commit.
6. Controleer na publicatie de hoofdpagina, importpreview, Instellingen en de responseheaders. Verander daarbij geen echte portefeuillegegevens.

## Rollback en incidenten

Bij een fout in productie:

1. Publiceer de laatst bekende goede opgeslagen Sites-versie opnieuw.
2. Wijzig of wis geen browseropslag als onderdeel van de rollback.
3. Controleer eerst de JSON-back-up voordat een herstelactie in de app wordt uitgevoerd.
4. Leg oorzaak, getroffen versie en herstel vast in de pull request of projectreview.

Bij mogelijke blootstelling van portefeuilledata: trek gedeelde toegang in, roteer persoonlijke providersleutels, bewaar de betrokken browseropslag voor onderzoek en herstel pas daarna uit een gecontroleerde back-up.
