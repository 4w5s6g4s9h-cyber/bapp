# Bapp — private beleggingstracker

Bapp (kort voor beleggingsapp) is een browserapp voor het importeren en analyseren van een eigen portefeuille. De officiële app draait privé op [bapp.grandcappu.com](https://bapp.grandcappu.com), een eigen Cloudflare Worker achter Cloudflare Access. De app houdt een lokale werkkopie in de browser én synchroniseert de volledige versie-4-backup automatisch met een centrale, per Access-gebruiker afgescheiden D1-opslag. De ingebouwde koersbronnen worden standaard automatisch gebruikt zolang de app open is en kunnen bij Instellingen worden uitgezet.

> Historische analyse en scenarioverkenning, geen beleggingsadvies. Gereconstrueerde koersen worden alleen voor visualisatie gebruikt; iedere analyse heeft een eigen minimum aan werkelijk waargenomen koersen.

## Gebruiken en lokaal starten

Gebruik voor de normale portefeuille de [canonieke app](https://bapp.grandcappu.com). Na de Cloudflare Access-aanmelding haalt een leeg nieuw apparaat de centrale versie automatisch op; wijzigingen, imports en nieuwe koershistorie worden daarna automatisch teruggeschreven. Kies in de private Codex Sites-app op ieder nieuw apparaat eenmaal **Koppel centrale portfolio**. De canonieke app voert de normale Access-aanmelding uit en geeft daarna automatisch een ondoorzichtige, 90 dagen geldige apparaatkoppeling terug; er hoeft geen sleutel te worden ingevoerd. GitHub Pages en lokale versies hebben geen toegang tot die centrale opslag; exporteer of importeer daar alleen bewust een JSON-back-up als je data van een oude origin wilt migreren.

Op de iPhone: open de app in Safari en kies **Deel → Zet op beginscherm**. Dat is geen cosmetische stap — Safari ruimt lokale opslag van gewone websites na ongeveer zeven dagen zonder bezoek op, en web-apps op het beginscherm zijn daarvan uitgezonderd. Een app op het beginscherm heeft bovendien eigen opslag; na de eerste Access-aanmelding haalt zij de centrale versie op en gebruik je daarna consequent dat icoon.

Voor lokale ontwikkeling:

```bash
python3 -m http.server 8642
```

Open daarna `http://localhost:8642`. Een HTTP-server is nodig voor betrouwbaar PWA- en service-workergedrag.

Bij rechtstreeks openen via `file://` kan aanvullend de lokale koersbrug worden gestart met `npm run prices:local`. Die luistert uitsluitend op `127.0.0.1:8643`, ontvangt alleen een gevalideerde ticker en haalt Yahoo-data server-side op, met Nasdaq als fallback voor Amerikaanse noteringen; hierdoor is geen browserproxy of extra API-sleutel nodig.

Voor ontwikkeling en controle is Node.js 22.13 of nieuwer nodig:

```bash
npm ci
npm run check
```

De tracker die onder `/tracker/` wordt geladen blijft gewone dependencyvrije HTML, CSS en JavaScript. De Sites-bouw- en serverlaag gebruikt daarnaast vastgepinde Next-, React-, vinext-, Vite- en Cloudflare-pakketten. De 18 expliciet toegestane trackerbestanden worden als tekst in de securityworker gebundeld, zodat de canonieke `/tracker/`-route nooit buiten de headercontrole om statisch wordt onderschept. Daarna wordt ook de gegenereerde Sites-serverbundel gevalideerd.

## Belangrijkste functies

- Dashboard met effecten én cash, zichtbare bronkoersdatums, cashflow-gecorrigeerd dagresultaat, TWR, jaarlijks geldgewogen rendement (XIRR), een direct onder de KPI’s zichtbare watchlist en een optionele, lokaal onthouden positiegroepering voor ETF’s, crypto en aandelen.
- Cashledger voor koop/verkoop, storting/opname, dividend/rente, fees/belasting, splits en assettransfers. Interne trades veranderen de externe inleg niet.
- Gemiddelde kostbasis, gerealiseerd resultaat, leesbaar afgeronde ledgerwaarschuwingen met tekort en herstelvolgorde, en brokerreconciliatie op aantallen en cash.
- JSON-import en aanvullende DEGIRO/Bitvavo-CSV-import met brokerspecifieke exportuitleg, laatste-importstatus, verplichte preview vóór opslag, rijdiagnostiek, fees, cash-/assettransfers, transactiededupe en rollback bij opslagfouten.
- Centrale, automatische synchronisatie van de volledige portfolio-backup tussen apparaten na Cloudflare Access-aanmelding. Iedere gebruiker krijgt een eigen versiereeks; gelijktijdige wijzigingen veroorzaken een zichtbare keuze in plaats van een stille overschrijving. De lokale browserkopie blijft bruikbaar als tijdelijke netwerkuitval optreedt.
- Volledige versie-4-backup en restore van ledger, reconciliatie, assets, gedateerde koersen, kwaliteitsstatus, watchlist, alerts, vaste DCA-plannen en doelallocaties; versies 2 en 3 blijven herstelbaar. De app toont type, naam, bewaarlocatie en laatste update van de automatische kopie. Chromium kan daarnaast één privé-JSON-bestand rechtstreeks bijwerken. Firefox, WebKit en andere browsers bewaren na activering een afzonderlijke automatische JSON-herstelkopie in IndexedDB, die op ieder moment downloadbaar is.
- Expliciete koerskwaliteit per kalenderdag: waargenomen, kort doorgetrokken of gereconstrueerd. Doorgetrokken data blijft maximaal één kalenderdag betrouwbaar voor crypto en vier voor aandelen/ETF’s. RSI, MACD, volatiliteit, correlatie en strategietests tellen elk hun eigen minimum aan waargenomen bronkoersen; onvoldoende data blokkeert alleen de betreffende functie.
- Eén Analyse-werkruimte met toetsenbordtoegankelijke subtabs voor Asset, Portefeuille, Planning en Strategie. Iedere subtab heeft inklapbare uitleg over interpretatie, aannames en datagrenzen. Een educatieve model-arena is optioneel en standaard verborgen. De asset- en strategiesubtab delen dezelfde gekozen asset.
- Een flitsvrije weergavekeuze met systeem-, licht en donker thema. De voorkeur blijft lokaal, de browserkleur wordt mee aangepast en grafieken worden direct opnieuw gerenderd.
- Een zelfstandige mobiele lay-out met volle inhoudsbreedte, vaste ondernavigatie, compacte KPI-kaarten, aanraakvriendelijke kernacties, veilige iPhone-randen en lokaal horizontaal scrollbare datatabellen.
- Assetweergave met RSI, MACD, waarnemingstelling en statistische uitschieters. De optionele model-arena gebruikt vier expanding-window walk-forward-folds; strategietests hebben transactiekosten en aparte in-/out-of-sample auto-tune.
- Cashflow-gecorrigeerde volatiliteit, Sharpe en drawdown. Correlatie gebruikt minimaal 60 gezamenlijke werkelijk waargenomen koersintervallen, toont de steekproef en leidt de annualisatiefactor af uit de feitelijke observatiefrequentie.
- Eén totale-portefeuilledefinitie voor asset- en cashwegingen, concentratie, wegingalerts en stressverlies. Doelallocatie vergelijkt uitsluitend met zelf ingevoerde percentages en kiest geen “optimale” portefeuille of transacties.
- DCA-plannen als lokale boekhoudautomatisering met een vast maandbedrag en een open assetzoeker op naam of ticker. Nieuwe assets worden pas na gevalideerde koershistorie geregistreerd en zijn daarna ook beschikbaar voor Analyse, Transacties en Alerts. Er worden geen brokerorders geplaatst; een termijn wordt pas geboekt op de eerste waargenomen koersdag vanaf de vervaldatum. Oude variabele modelplannen worden gepauzeerd totdat de gebruiker ze expliciet omzet.
- In-app alerts; geen achtergrondserver en dus geen push wanneer de app gesloten is.
- Standaard automatisch verversen zolang de app open is: crypto maximaal elk uur in één batch en aandelen/ETF’s maximaal dagelijks in batches van tien, waarbij huidige posities en watchlist altijd voorgaan.
- Offline shell via een service worker die uitsluitend succesvolle same-origin-responses cachet.

## Privacy en externe data

De app gebruikt haar koersbronnen standaard automatisch. Via **Instellingen → Koersbronnen en netwerk** kunnen ze volledig worden uitgezet. Alleen assetzoektermen, tickers of externe asset-id's gaan naar deze diensten:

- CoinGecko voor crypto;
- Yahoo Finance (compacte dagroute, daarna de gewone grafiekroute) en Nasdaq via de afgeschermde koersbrug voor aandelen en ETF's, en als lokale koersbrug voor ontwikkeling;
- Alpha Vantage via een afgeschermde serverroute als automatische fallback;
- Frankfurter voor conversie naar EUR.

Transacties, aantallen, kostprijzen en portefeuillewaarden worden niet in koersbron-calls meegestuurd. De canonieke app verstuurt die financiële gegevens uitsluitend via de eigen Access-beveiligde portfolio-API. De private Sites-app gebruikt na de eenmalige koppeling alleen `sync.bapp.grandcappu.com`: deze afzonderlijke host levert geen app of data zonder een 256-bits apparaat-token, accepteert alleen de vaste private Sites-origin en dezelfde strikt gevalideerde volledige backuppayload, en bewaart uitsluitend de hash van het token naast de gekoppelde Access-identiteit. De browser verstuurt geen portfolio naar CoinGecko, Yahoo, Nasdaq, Alpha Vantage of Frankfurter. De canonieke app probeert per aandeel of ETF eerst Yahoo Finance/Nasdaq via de eigen afgeschermde koersbrug. Omdat deze gratis diensten verzoeken vanaf hostingnetwerken soms blokkeren, publiceert iedere browser bij openen ook zijn reeds geverifieerde openbare ticker-/EUR-dagreeksen naar de strikt gevalideerde, private appcache. Alleen ticker, naam, bron, tijdstippen en koersen zijn toegestaan; onbekende velden worden geweigerd. Zo kan Firefox automatisch dezelfde openbare koersreeks gebruiken die een ander browserprofiel al heeft verkregen, zonder diens portefeuille te ontvangen. De cache bewaart de nieuwste reeks maximaal 24 uur en weigert een oudere reeks over een nieuwere heen te schrijven. Alleen wanneer noch cache noch sleutelvrije route een bruikbare reeks levert, gebruikt de serverroute Alpha Vantage met de gedeelde providersleutel; ook een geslaagde Alpha-dagreeks wordt server-side hergebruikt. Een kortstondige Alpha Vantage-sessie in het browsergeheugen is uitsluitend de laatste uitwijkroute wanneer de serverroute tijdelijk niet beschikbaar is. Ontbrekende bronkoersen worden bij openen ieder uur opnieuw geprobeerd; betrouwbare aandelenkoersen maximaal dagelijks. Lokaal gebruikt de app dezelfde Yahoo/Nasdaq-logica via de loopback-koersbrug. De Sites-runtime bewaart de gedeelde providersleutel als secret; de sleutel staat niet in lokale opslag, back-ups, clientcode of de Git-repository. Iedereen met toegang tot de private app kan een eventueel uitgegeven tijdelijke providersessie technisch gebruiken, daarom blijft Sites-toegang beperkt tot de eigenaar.

Automatisch verversen staat standaard aan, heeft een eigen uitschakelaar en wordt na backupherstel opnieuw geactiveerd. CoinGecko-spotprijzen worden maximaal eenmaal per uur in één call bijgewerkt; de publieke historische route levert maximaal 365 dagen. De gratis aandelenbronnen leveren dagdata; daarom worden aandelen en ETF’s maximaal eenmaal per dag en in kleine batches bijgewerkt. Bij een herkende Alpha Vantage-daglimiet stopt de app verdere Alpha-calls en plant zij binnen zes uur een nieuwe poging. Bij terugkeer naar een verouderde tab controleert de app direct of een groep aan de beurt is. Browsers mogen achtergrondtabs pauzeren en er wordt niets uitgevoerd wanneer de app gesloten is. Dynamisch gevonden CoinGecko-ID’s worden lokaal bij de watch-asset bewaard, zodat ook die koppelingen een reload overleven.

`localStorage` is niet versleuteld en wordt gedeeld door pagina's op dezelfde origin. De private Sites-toegang voorkomt niet dat iemand met toegang tot het apparaat of browserprofiel de lokale werkkopie én de apparaatkoppeling kan lezen. Gebruik de app daarom op een vertrouwd apparaat. De centrale D1-kopie is geen publiek bestand en wordt niet in de appbundle of Git opgeslagen: de canonieke route vereist Cloudflare Access en de Sites-route vereist zowel de private Sites-origin als een random token waarvan alleen de hash centraal staat. Een centrale backup is begrensd op 1,75 MB vanwege de veilige D1-rijlimiet; de huidige voorbeeldimport past daar ruim binnen. Backupbestanden bevatten financiële data en horen niet in Git of gedeelde opslag. Localhost en `file://` blijven afzonderlijke origins zonder centrale toegang.

De gekoppelde automatische back-up gebruikt waar beschikbaar de File System Access API. De gebruiker kiest het bestand zelf en moet na het vervallen van browserrechten opnieuw schrijftoegang geven. Firefox en andere browsers zonder deze API bieden een expliciet te activeren alternatief: na iedere afgeronde wijziging wordt dezelfde canonieke JSON-payload afzonderlijk in IndexedDB opgeslagen en kan de laatste herstelkopie worden gedownload. Een browsersnapshot is geen extern bestand en verdwijnt wanneer alle websitedata wordt gewist; download daarom periodiek een kopie. Zowel het gekoppelde financiële bestand als de browsersnapshot is onversleuteld.

## Data-integriteit

- Asset-id's, datums, getallen, reekslengtes, kleuren en externe antwoorden worden gevalideerd.
- Een restore accepteert backup-schema 2, 3 en 4, migreert oude trades waarderingsneutraal naar ledgerschema v4 en activeert de ingebouwde koersverversing opnieuw.
- Marktseries bewaren hun eigen begindatum en kwaliteitsstatus. Oude ongedateerde reeksen uit schema 2/3 worden fail-closed als gereconstrueerd gemigreerd, zodat een latere appstart ze niet stilzwijgend naar nieuwe kalenderdagen verschuift of in analyses laat teruglekken.
- Iedere positie toont de datum van haar laatste waargenomen bronkoers. Een oudere waarde blijft zichtbaar voor reconstructie, maar actuele rendementen en wegingalerts worden geblokkeerd zodra de markt-afhankelijke actualiteitsgrens is verstreken.
- Handmatige, generieke, broker- en backupimports weigeren toekomstige boekingsdatums. Een reeds lokaal aanwezige toekomstige boeking wordt niet op vandaag geklemd, maar overgeslagen en als ledgerprobleem gemeld.
- JSON-, CSV- en backupimports schrijven pas na een expliciete previewbevestiging. De preview toont herkende, genegeerde, afgewezen, afgeleide en dubbele rijen; een onbekende transactierichting wordt nooit stil als koop geïnterpreteerd.
- Een generieke boeking buiten EUR vereist een expliciete factor naar EUR. DEGIRO koppelt een ISIN alleen via opgeslagen assetmetadata; zonder veilige EUR-waarde of expliciete EUR-factor wordt de rij afgewezen in plaats van de notatiekoers als euro te boeken.
- Alleen externe stortingen, opnames en transfers worden uit dagrendement en TWR gefilterd; interne trades, dividend en fees blijven terecht onderdeel van het resultaat.
- Een ongeldige verkoop/transfer of split zonder positie wordt fail-closed genegeerd en als ledgerprobleem getoond; een nieuwe handmatige boeking mag het historische cashsaldo niet verder negatief maken.
- Bitvavo-EUR-funding wordt als cash geboekt en kan uit een eerdere export komen; trades zonder aantoonbare funding worden geblokkeerd. Fees in de verhandelde crypto corrigeren aantal én EUR-kost. Een transfer zonder eigen waarde mag alleen een werkelijk waargenomen bronkoers van die dag gebruiken; stakingrewards houden nul kostbasis zonder fictieve externe inleg.
- Reconciliatie gebruikt voor aantallen een tolerantie van een halve eenheid op de zevende getoonde decimaal en voor cash één eurocent, zodat weergaveafronding geen vals verschil oplevert.
- Aandelen in een vreemde valuta worden alleen geregistreerd als ook een geldige EUR-reeks beschikbaar is; anders faalt de import veilig.

## Architectuur

| Bestand | Verantwoordelijkheid |
|---|---|
| `js/data.js` | Datumgrid, assets, koerskwaliteit, schema-v4-gebeurtenissen, cashledger, kostbasis, reconciliatie en portefeuillewaarden |
| `js/importer.js` | JSON/CSV-import, backup/restore, atomaire opslag en ingebouwde koersbronnen |
| `js/ml.js` | Indicatoren, technische strategiescore, optionele walk-forward model-arena en scenariosimulatie |
| `js/portfolio-math.js` | TWR, XIRR/XNPV, correlatie, doelallocatie-afwijking, benchmark en stressscenario's |
| `js/backtest.js` | Transparante technische strategieën, kosten, playback en auto-tune |
| `js/catalog.js` | Watchlistcatalogus en gevalideerde watch-only assets |
| `js/dca.js` | DCA-plannen, historische simulatie en lokale termijnboeking |
| `js/alerts.js` | Validatie en evaluatie van lokale alerts |
| `js/backup.js` | Gekoppelde Chromium-bestandsreferentie, cross-browser IndexedDB-herstelkopie, toestemmingsstatus, download en gebundelde seriële JSON-back-up |
| `js/cloud-sync.js` | Centrale versie-sync, lokale cachemarkering, conflictkeuze en herstel op een nieuw apparaat |
| `js/charts.js` | SVG- en canvasweergaven |
| `js/app.js` | UI-state, toegangscontroles voor analyses en interactie |
| `worker/portfolio.ts` + `worker/access.ts` | Access-tokenvalidatie, begrensde portfolio-API, D1-versies en conflictcontrole |
| `sw.js` | Offline app-shellcache |

De scripts zijn klassieke browserscripts en delen bewust één globale runtime. Dat houdt deployment simpel, maar maakt modulegrenzen minder afdwingbaar dan met ES-modules.

## Testen en deployment

`npm run check` voert de unit-/regressietests en de publieke-runtimecontrole uit. De tests dekken onder meer boekhoudkundige invarianties, de canonieke automatische-backuppayload inclusief doelallocatie, veilige DCA-migratie, datumvaste marktdata, koersactualiteit, toekomstige boekingen, preview zonder mutatie, brokerimports, providerlimieten, de strikt begrensde gedeelde marktcache en de lokale koersbrug, XIRR, feature-specifieke waarnemingsgrenzen, gezamenlijke koerssampling, cashweging, centrale D1-versies, Accessvereisten, automatische eerste synchronisatie, herstel op een nieuw apparaat en expliciete conflicten. De controle faalt bij onder meer een syntaxfout, cacheversiemismatch, ontbrekend allowlistbestand, gevolgd privépaddata, een ontbrekende Sites-buildcheck of ontbrekende serverheaders.

Installeer voor een lokale browsermatrix één keer de browsers en draai daarna alle gebruikersflows:

```bash
npx playwright install chromium firefox webkit
npm run test:e2e
```

De twaalf logische Playwright-scenario's testen de lege staat, niet-schrijvende importpreview, toetsenbordmodals, themakeuze en persistentie, beide automatische back-uproutes, de expliciete lokale Firefox-route, herstelkopiedownload en -identiteit, broker-CSV-begeleiding, de Analyse-subnavigatie en uitleg, leesbare ledgertekorten, de open DCA-assetzoeker, optionele positiegroepering, de mobiele ondernavigatie en schermbreedte, neutrale reconciliatie, backuprestore van schema 2/3/4, analyseweergave, afwezigheid van ongewenste externe requests en een service-workerupdate. De browserspecifieke checks draaien alleen in hun doelbrowser; over de drie browserprojecten zijn daardoor 30 tests actief en zes bewust overgeslagen.

GitHub Actions voert bij iedere pull request en push drie afzonderlijke controles uit: `test`, `sites-build` en `browser-e2e`. De Sites-build maakt een schoon artifact, kopieert exact 18 goedgekeurde trackerbestanden naar `/tracker/`, controleert het serverentrypoint en de hostingmetadata en bewaart het artifact tijdelijk voor diagnose. `npm run build:sites` voert lokaal eerst alle snelle controles uit en bouwt daarna hetzelfde artifact.

De canonieke live app staat privé op [bapp.grandcappu.com](https://bapp.grandcappu.com). Eén gedeelde configuratie levert CSP inclusief `frame-ancestors`, anti-framing, `nosniff`, een strikt referrerbeleid, een beperkend permissionsbeleid en `noindex` aan zowel de worker als de rechtstreeks geserveerde statische assets. De oude Pages-workflow is verwijderd en die origin wordt niet meer als ondersteunde productieomgeving bijgewerkt.

### Deployen naar de eigen Cloudflare-account

```bash
npm run deploy
```

Die opdracht vindt of maakt eerst de centrale D1-database in de ingelogde Cloudflare-account, bouwt het artifact, past de versie-migraties toe en publiceert dezelfde Worker op twee custom domains: de Access-beveiligde app op `bapp.grandcappu.com` en de routebeperkte token-API op `sync.bapp.grandcappu.com`. Cloudflare beheert voor beide DNS en certificaten. De database-UUID blijft buiten Git en de browserbundle. Gebruik `npm run deploy:dry-run` om alleen te controleren zonder te publiceren; `BAPP_HOSTNAME=…` en `BAPP_SITES_SYNC_HOSTNAME=…` kunnen de hostnamen vervangen. GitHub Actions doet hetzelfde bij iedere push naar `main` via [.github/workflows/deploy.yml](.github/workflows/deploy.yml); die workflow heeft de repositorysecrets `CLOUDFLARE_API_TOKEN` en `CLOUDFLARE_ACCOUNT_ID` nodig.

Eenmalig in te stellen buiten deze repository:

1. `npx wrangler secret put ALPHA_VANTAGE_API_KEY` — de providersleutel hoort nergens in Git of lokale opslag.
2. Cloudflare Zero Trust → Access → een self-hosted applicatie op `bapp.grandcappu.com`, met een policy die uitsluitend het eigen e-mailadres toestaat en een sessieduur van bijvoorbeeld een maand.

Access zet een loginpoort vóór de hele origin. Let op één praktisch punt op iOS: als de Access-sessie verloopt terwijl de app vanaf het beginscherm draait, kan de login-redirect naar Safari springen. Een langere sessieduur maakt dat zeldzaam.

| Gebruiksvorm | Status | Toegang | Opslag | Lokale koersbrug |
|---|---|---|---|---|
| `bapp.grandcappu.com` | Canoniek | Privé via Cloudflare Access | Centrale D1-versie + lokale browserwerkkopie | Nee |
| Codex Sites | Privé secundair | Sites-toegang + eenmalige apparaatkoppeling via Cloudflare Access | Dezelfde centrale D1-versie + eigen lokale browserwerkkopie | Nee |
| `http://localhost:8642` | Ontwikkeling/herstel | Alleen lokaal netwerkproces | Eigen localhost-`localStorage` | Ja |
| `file://` | Beperkte noodroute | Lokaal bestand | Eigen file-originopslag | Ja; service worker niet beschikbaar |
| GitHub Pages | Legacy | Niet meer ondersteund | Afzonderlijke oude origin | Nee |

Zie [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) voor de release-, controle- en rollbackprocedure en [docs/PROJECT_REVIEW.md](docs/PROJECT_REVIEW.md) voor de kritische beoordeling en resterende risico's.
