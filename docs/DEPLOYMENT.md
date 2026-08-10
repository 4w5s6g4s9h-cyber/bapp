# Productiehandboek

## Canonieke omgeving

De enige ondersteunde productieomgeving is de eigen Cloudflare Worker:

<https://bapp.grandcappu.com>

Cloudflare Access bewaakt de canonieke app met een policy op één e-mailadres. De tracker heeft een lokale browserwerkkopie én een centrale, per Access-gebruiker afgescheiden D1-versie van de volledige schema-4-backup. De Worker valideert het Access-token nogmaals voordat de canonieke portfolio-API de D1-binding kan lezen of schrijven. Browseropslag is origin-gebonden. De private Codex Sites-app gebruikt daarom geen cross-site cookie: ieder apparaat ontvangt na een top-level Access-aanmelding een random 256-bits token via een URL-fragment. Alleen de hash, Access-eigenaar en vervaldatum staan in D1. `sync.bapp.grandcappu.com` accepteert vervolgens uitsluitend eenvoudige POST-aanvragen vanaf de vaste Sites-origin met zo'n geldig token en serveert op alle andere paden 404. Andere origins, localhost, `file://` en GitHub Pages kunnen de centrale versie niet gebruiken.

## Publicatieketen

Een productieversie moet aan alle volgende voorwaarden voldoen:

1. De bron staat in GitHub en de te publiceren commit is exact herleidbaar.
2. De snelle regressie- en publicatiecontrole slaagt.
3. De browsermatrix slaagt in Chromium, Firefox en WebKit.
4. De reproduceerbare Sites-build slaagt en bevat exact de 18 goedgekeurde trackerbestanden.
5. Het artifact bevat het Sites-serverentrypoint, de actuele hostingmetadata en de `PORTFOLIO_DB`-binding.
6. Pas daarna wordt van dezelfde commit gepubliceerd: `npm run deploy` vanaf de gemergede commit, of de `Deploy`-workflow in GitHub Actions. Die vindt of maakt de D1-database, past de migraties toe en publiceert daarna de Worker.

Rechtstreeks publiceren vanuit een niet-gepushte werkmap is niet toegestaan. Tokens, tijdelijke publicatiearchieven en financiële exports horen nooit in Git of in blijvende configuratie.

## Beveiligingsgrenzen

De publieke `/tracker/`-route bevat zelf geen direct onderschepbare statische bestanden: de 18 allowlistbestanden zijn als tekst in de Sites-worker gebundeld en iedere trackerresponse krijgt daar haar headers. Eén projectgestuurde configuratie levert daarnaast dezelfde beveiligingsheaders via de statische-assetregels als tweede verdedigingslaag voor overige assets:

- CSP met een gesloten standaard, expliciete koersproviders, de afzonderlijke sync-host en `frame-ancestors 'none'`;
- `X-Content-Type-Options: nosniff`;
- `Referrer-Policy: no-referrer`;
- HSTS voor uitsluitend HTTPS na de eerste beveiligde verbinding;
- een beperkende `Permissions-Policy`;
- anti-framing en same-origin resource-/openerbeleid;
- `X-Robots-Tag: noindex, nofollow, noarchive`;
- `no-store` voor navigatie- en HTML-responses.

De headercontrole beschermt niet tegen een gecompromitteerd apparaat, browserprofiel of toegelaten same-origin script. `localStorage` en JSON-back-ups blijven onversleutelde financiële data. De centrale backup is bewust begrensd op 1,75 MB (onder de D1-rijlimiet), wordt nooit in Git of browserassets opgenomen en gebruikt optimistische revisies: een gelijktijdige wijziging leidt tot een zichtbare keuze, niet tot een stille overschrijving.

## Releasecontrole

Voor iedere release:

1. Download vanuit de canonieke app een actuele JSON-back-up en voer periodiek een herstelproef in een apart browserprofiel uit. Controleer daarbij dat het nieuwe profiel na Access-aanmelding de centrale versie ophaalt.
2. Draai `npm run build:sites` en daarna de volledige browsermatrix.
3. Controleer dat alleen bedoelde bronbestanden zijn gewijzigd.
4. Publiceer via een pull request; de drie CI-controles moeten groen zijn.
5. Maak en publiceer de Sites-versie uitsluitend van de gemergede commit.
6. Controleer dat `sync.bapp.grandcappu.com` alleen de token-POST-route aanbiedt, een onbekend token met 401 weigert en geen Cloudflare Access-loginredirect geeft.
7. Controleer daarna de hoofdpagina, importpreview, Instellingen, de eenmalige Sites-koppeling, de centrale synchronisatiestatus en de responseheaders. Verander daarbij geen echte portefeuillegegevens.

## Rollback en incidenten

Bij een fout in productie:

1. Publiceer de laatst bekende goede opgeslagen Sites-versie opnieuw.
2. Wijzig of wis geen browseropslag of centrale D1-versie als onderdeel van de rollback.
3. Controleer eerst de JSON-back-up en de centrale revisie voordat een herstelactie in de app wordt uitgevoerd.
4. Leg oorzaak, getroffen versie en herstel vast in de pull request of projectreview.

Bij mogelijke blootstelling van portefeuilledata: trek gedeelde toegang in, roteer persoonlijke providersleutels, bewaar de betrokken browseropslag voor onderzoek en herstel pas daarna uit een gecontroleerde back-up.
