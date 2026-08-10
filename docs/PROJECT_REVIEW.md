# Kritische projectbeoordeling en verbeterplan

Datum: 9 augustus 2026
Scope: app, hoofddoel, aannames, architectuur, code, cybersecurity, functies, tests en deployment.

## Samenvattend oordeel

De app is geschikt als private portefeuilleviewer voor één vertrouwde Access-gebruiker op meerdere eigen apparaten, mits de gebruiker begrijpt dat browseropslag geen kluis is, centrale opslag geen vervanging is voor een eigen backup en historische modellen geen adviesmotor zijn. De oorspronkelijke versie had bruikbare visualisaties, maar liet gereconstrueerde data doorstromen naar statistiek en ML, behandelde cashflows als rendement, maakte impliciete netwerkcalls en had geen regressietests of CI. Daardoor waren vooral de financiële uitkomsten overtuigender gepresenteerd dan de datakwaliteit toeliet.

Versie 16 herstelde daarnaast de belangrijkste boekhoudkundige grens. Trades zijn niet langer automatisch gelijk aan externe inleg: een schema-v4-ledger verwerkt effecten en cash gezamenlijk, met fees, belasting, dividend, rente, splits en transfers. Gemiddelde kostbasis, gerealiseerd resultaat, TWR, XIRR en brokerreconciliatie komen nu uit dezelfde gebeurtenisstroom. Oude schema-v3-trades migreren waarderingsneutraal en versie-2-backups blijven herstelbaar.

Versie 17 sluit vervolgens een kritieke tijdsdimensiefout: marktdata wordt met een expliciete begindatum opgeslagen en bij een nieuwe kalenderdag op datum geprojecteerd, in plaats van de oude positionele reeks stilzwijgend als “eindigend vandaag” te herinterpreteren. Iedere waarde heeft nu de status waargenomen, doorgetrokken of gereconstrueerd. Dagresultaat, koersalerts en DCA-uitvoering vereisen een waargenomen koers; historische analyses mogen waargenomen en transparant doorgetrokken kalenderdagen gebruiken, maar nooit reconstructies. Oude ongedateerde marktdata migreert fail-closed en blijft als lokale rollbackkopie bewaard. De app blijft bewust een statische browserapp; dat is tegelijk haar sterkste privacy-eigenschap en haar voornaamste operationele beperking.

Versie 18 maakt ook de actualiteit van die marktdata afdwingbaar. Een doorgetrokken koers is maximaal één kalenderdag betrouwbaar voor crypto en vier voor aandelen/ETF’s; daarna blijft de waarde zichtbaar, maar wordt zij gereconstrueerd/verouderd en zijn actuele rendementen, analyses en wegingalerts geblokkeerd. Dashboard, posities, watchlist, assetdetail en instellingen tonen de laatste waargenomen bronkoersdatum. Toekomstige boekingen worden bij invoer en import geweigerd en reeds aanwezige toekomstige gebeurtenissen worden niet langer op vandaag geklemd. Afgeleide TWR-state wordt bij iedere relevante mutatie ongeldig gemaakt.

Versie 19 sluit de resterende fail-open grenzen in import. JSON, CSV en backuprestore doorlopen nu eerst een niet-schrijvende preview met aantallen en concrete voorbeelden van herkende, afgewezen, genegeerde, afgeleide en dubbele rijen; opslag volgt alleen na een expliciete bevestiging. Onbekende transactierichtingen worden niet langer koop, DEGIRO-notatiekoersen worden niet zonder bewezen EUR-waarde of expliciete EUR-factor geboekt en de persoonsgebonden ISIN-tabel is verwijderd. Bitvavo-trades vereisen EUR-funding in de huidige of bestaande import, fees in de verhandelde crypto corrigeren aantal en kosten, en een latere fundingexport herclassificeert eerdere directe trades pas na preview. Transfers zonder eigen waarde vereisen een waargenomen dagkoers. Reconciliatie accepteert uitsluitend de afronding die de UI zelf op zeven decimalen toont; Frankfurter-calls gebruiken dezelfde timeoutgrens als de andere koersproviders.

Versie 20 corrigeert de belangrijkste resterende vertekening in de kwantitatieve laag. Correlatie en Markowitz gebruiken niet langer alle kalenderdagen, waarbij een doorgetrokken vlak aandelenweekend tegenover een echte cryptobeweging stond, maar alleen opeenvolgende datums waarop alle betrokken assets werkelijk zijn waargenomen. Minder dan 60 gezamenlijke rendementsintervallen blokkeert de uitkomst; steekproefperiode, omvang en afgeleide periodes-per-jaar zijn zichtbaar. Assetwegingen, cashweging, diversificatie, alerts en stressverlies gebruiken nu dezelfde totale-portefeuillewaarde. Cash blijft ongewijzigd onder een stressscenario en blijft bewust buiten de risky-asset-frontier. Dashboardafleidingen hergebruiken daarnaast één expliciete 1.095-daagse ledger in plaats van die meerdere keren per render opnieuw op te bouwen.

Versie 21 maakt de gebruikers- en releasegrenzen reproduceerbaar. Vijf logische Playwright-scenario's lopen in Chromium, Firefox en WebKit met synthetische data en bewaken de lege staat, fail-closed importpreview, toetsenbordfocus, schema-2/3/4-restore, kwantitatieve weergave, service-workerupgrade en de afwezigheid van onverwachte externe requests. De matrix legde een WebKit-specifiek focusverlies via de systeembestandskiezer en muisklikken bloot; modals bewaren daarom nu expliciet hun activerende element. CI heeft afzonderlijke verplichte checks voor de Node-suite en de browsermatrix. GitHub Pages bouwt niet langer vanuit de repository-root, maar publiceert uitsluitend een opnieuw gevalideerde `dist/` met 15 individueel goedgekeurde runtimebestanden. `main` vereist beide actuele checks en opgeloste reviewgesprekken; force-push en branchverwijdering zijn uitgeschakeld.

Versie 22 maakt koersverversing onderdeel van de standaardruntime. CoinGecko en een Alpha Vantage-clienttoken zijn ingebouwd, netwerk en automatische verversing worden eenmalig voor bestaande browsers geactiveerd en backupherstel zet die standaard terug. De gebruiker hoeft geen sleutel meer te beheren; volledige opt-out blijft beschikbaar. Omdat GitHub Pages geen backend heeft, is het clienttoken in de statische JavaScript-bundle publiek uitleesbaar. De browsermatrix onderschept koersproviders met synthetische antwoorden, maar bewaakt dat alleen expliciet goedgekeurde provider-origins worden benaderd.

Versie 23 corrigeert de dagelijkse doelkeuze: huidige posities en watchlist gaan vóór verkochte assets, de catalogus en brokerbeurs leveren de juiste Europese symboolsuffix en bestaande browsers proberen na de migratie onmiddellijk opnieuw. Daardoor verbruikt de app de officieel tot 25 dagelijkse calls beperkte ingebouwde Alpha Vantage-sleutel eerst voor de werkelijk aangehouden posities. Een herkende daglimiet stopt extra Alpha-calls en plant binnen zes uur een herpoging. Publieke CORS-proxy's blijven uitgesloten.

Versie 24 voegt voor de lokale `file://`-app een loopback-koersbrug toe. Die luistert uitsluitend op `127.0.0.1`, accepteert alleen gevalideerde tickers en vraagt Yahoo server-side op, met de officiële Nasdaq-historieroute als sleutelvrije fallback voor Amerikaanse noteringen. Browser-CORS vormt daardoor geen blokkade meer en er is geen publieke tussenproxy nodig. De nieuwe routeringsmigratie forceert één onmiddellijke herpoging.

Versie 25 verbetert de dagelijkse beheerworkflow. `localStorage` blijft de primaire opslag, maar een Chromium-browser kan na één expliciete bestandskeuze een privé-JSON-back-up koppelen. Afgeronde wijzigingen uit transacties, imports, DCA, watchlist, alerts, koershistorie en reconciliatie worden gebundeld en serieel naar dezelfde canonieke schema-4-payload geschreven; ontbrekende toestemming of een bestandsfout blokkeert de lokale boeking nooit. De watchlist staat direct onder de dashboard-KPI’s en Transacties bevat brokerspecifieke CSV-uitleg en laatste-importstatus. Asset Analyse, Backtest en Inzichten delen één hoofdmenu-item met drie toetsenbordtoegankelijke subtabs. Reconciliatie is zonder momentopname neutraal en ingeklapt, ledgerproblemen tonen hersteladvies en het persistente importverslag kan worden verborgen.

Versie 26 voegt een lokale, vroeg toegepaste weergavevoorkeur toe. Systeem-, licht en donker thema worden vóór de stylesheet gekozen om een kleurflits te voorkomen. De browserkleur, CSS-oppervlakken, contrastkleuren en SVG-/canvasgrafieken volgen dezelfde keuze; een systeemwijziging wordt live verwerkt zolang `Systeem` actief is.

Versie 27 herstelt de cross-browsergrens van automatische back-ups. De directe koppeling aan hetzelfde gekozen bestand blijft beschikbaar via de beperkte File System Access API, maar Firefox, WebKit en andere browsers zonder `showSaveFilePicker` worden niet meer uitgeschakeld. Zij kunnen expliciet een afzonderlijke canonieke JSON-herstelkopie in IndexedDB activeren; iedere afgeronde persistente wijziging werkt die kopie serieel bij, een reload behoudt haar en een gebruikersactie downloadt het actuele JSON-bestand. De UI zegt expliciet dat deze route geen extern bestand rechtstreeks kan overschrijven en dat wissen van alle websitedata ook de interne herstelkopie verwijdert.

Versie 28 verwijdert een publieke providersleutel en maakt de lokale koersbrug de voorkeursroute op `file://`, localhost en 127.0.0.1. De brug accepteert alleen die lokale origins of de expliciete `null`-origin van een lokaal bestand; andere origins krijgen HTTP 403. Een persoonlijke Alpha Vantage-sleutel blijft optioneel en lokaal. Wissen downloadt eerst een herstelkopie en overschrijft een bestaande automatische back-up niet met een lege toestand.

Versie 29 vervangt de algemene 90%-poort door functie-specifieke datacontracten. RSI, MACD, volatiliteit, strategie, model-arena en correlatie tellen werkelijk waargenomen koersen binnen een expliciet venster. Portefeuillerisico gebruikt huidige gewichten en gezamenlijke waargenomen intervallen; één asset met onvoldoende historie blokkeert niet langer alle onafhankelijke analyses.

Versie 30 herijkt de productvisie rond controleerbare analyse. Koop-/verkooplabels, de 30-daagse neurale projectie, de globale modelstatus, variabele model-DCA en concrete max-Sharpe-orders zijn uit de kern verwijderd. De Analyse-werkruimte bevat Asset, Portefeuille, Planning en Strategie; een walk-forward model-arena is optioneel en standaard verborgen. Planning gebruikt drie vaste, zichtbare scenario-aannames. Portefeuille gebruikt regelgebaseerde controles en een door de gebruiker ingevulde doelallocatie, zonder optimalisatie of ordervoorstel. Legacy variabele DCA-plannen worden fail-closed gepauzeerd tot expliciete omzetting. Doelallocaties gaan mee in de canonieke back-up.

Versie 31 maakt Codex Sites de canonieke, private productieomgeving en herstelt de publicatieketen rond die keuze. De dependencyvrije tracker blijft beperkt tot 17 expliciet toegestane bestanden onder `/tracker/`; de afzonderlijke Sites-wrapper krijgt een reproduceerbare CI-build, een artifactvalidator en gedeelde HTTP-securityheaders voor zowel worker- als statische responses. GitHub Pages wordt niet langer bijgewerkt. Iedere Sites-versie moet uit een gepushte, geteste commit worden gebouwd en de documentatie waarschuwt expliciet dat browseropslag niet tussen Sites, localhost, `file://` en de oude Pages-origin wordt gedeeld.

Versie 34 maakt de interface daadwerkelijk responsief in plaats van alleen smaller. Onder 760 px gebruikt de hoofdinhoud de volledige viewport en verandert de zijbalk in een vaste, aanraakvriendelijke ondernavigatie. KPI’s, formulieren, modals, analysetabs en meldingen krijgen compacte mobiele afmetingen en veilige ruimte voor schermranden en browserbalken; brede financiële tabellen scrollen binnen hun kaart zonder de pagina zelf te verbreden. Een afzonderlijke browserflow bewaakt dit in Chromium, Firefox en WebKit.

Versie 38 herstelt de automatische aandelenkoersen na een productiebevinding: de Sites-runtime kon Yahoo, Nasdaq en Alpha Vantage zelf niet uitgaand bereiken, terwijl browsercalls naar Alpha Vantage wel zijn toegestaan. De private app vraagt daarom één niet-cachebare providersessie op en bewaart de sleutel alleen in het paginageheugen; daarna krijgt iedere asset één directe Alpha-call en hooguit één serverfallback. Dit voorkomt de eerdere requeststorm, forceert voor bestaande browsers één onmiddellijke herpoging en hernoemt de verouderde ticker `CONX` automatisch naar `CNXX`. De sleutel blijft buiten lokale opslag, back-ups, clientcode en Git, maar iedere geauthenticeerde gebruiker van de private site kan de tijdelijke sessie technisch inspecteren; eigenaarstoegang blijft daarom een harde aanname.

Versie 39 corrigeert de automatische doelkeuze op de feitelijke koerskwaliteit. Recente importmetadata telt niet langer als succesvolle bronkoers wanneer de marktserie geen enkele waargenomen observatie bevat; zulke huidige posities en watchlist-assets gaan onmiddellijk mee in de eerstvolgende aandelenbatch. De routeringsmigratie opent zowel het crypto- als aandelenvenster eenmalig opnieuw. CoinGecko-historie gebruikt voortaan de ondersteunde publieke grens van 365 dagen, terwijl het driejarige interne datumgrid en langere lokale Yahoo/Nasdaq-historie behouden blijven.

Versie 40 toont de geladen appversie als een subtiel, altijd zichtbaar label in de dashboardkop. Een statische kwaliteitspoort dwingt af dat dit label, alle browserassets en de service-workercache hetzelfde versienummer gebruiken, zodat de indicator niet ongemerkt achterloopt op de daadwerkelijk geladen code.

Versie 41 herstelt de aandelen- en ETF-route voor Firefox en andere afzonderlijke browserprofielen. De canonieke app probeert voortaan eerst de sleutelvrije Yahoo/Nasdaq-brug, daarna de afgeschermde Alpha Vantage-serverroute en pas als laatste de CORS-gevoelige kortstondige browsersessie. Een eenmalige routeringsmigratie wist een eerder vastgelopen wachttijd. Dit beperkt het verbruik van de gratis Alpha Vantage-daglimiet en verkleint sterk het risico dat het ene browserprofiel de koersruimte van het andere verbruikt.

Versie 42 corrigeert de productieaanname die versie 41 nog onvolledig maakte. Workerlogs bewezen dat Yahoo Chart en Nasdaq vanuit de Sites-runtime voor iedere Firefox-call direct HTTP 502 opleverden; een browser met eerder opgeslagen Alpha-data verborg dit tijdens de eerste livecontrole. De koersbrug gebruikt nu eerst Yahoo's compacte Spark-dagroute, met de bestaande Chart/Nasdaq-combinatie als fallback. Geslaagde marktreeksen en Alpha-dagreeksen worden zes uur in de Cloudflare-edgecache gedeeld, zodat browserprofielen niet langer onafhankelijk dezelfde gratis providerquota verbruiken. Een nieuwe routeringsmigratie forceert in bestaande browsers één onmiddellijke herstelpoging.

Versie 43 sluit ook de resterende productiegrens die versie 42 blootlegde: ook Yahoo Spark krijgt vanuit de Sites-runtime direct HTTP 502, terwijl de koersreeks in een bestaand browserprofiel al betrouwbaar en in EUR opgeslagen kan zijn. Na de providercontrole deelt de app daarom uitsluitend reeds geverifieerde openbare ticker-/EUR-dagreeksen binnen het vierdaagse actualiteitsvenster met de eigen private marktcache. De server accepteert alleen exact zes marktvelden, valideert origin, omvang, symbool, valuta, bron, datums en prijzen, weigert onbekende velden en bewaart nooit transacties, aantallen of portefeuillewaarden. Iedere bronkoersdag heeft een afzonderlijke cachesleutel, zodat een gelijktijdige oudere bronkoersdag de nieuwere dag niet kan overschrijven. De cache leeft maximaal 24 uur; ieder browserprofiel dat de reeks eenmaal heeft ontvangen kan haar bij een volgende start zelf opnieuw beschikbaar maken zolang de waarneming actueel is. Een nieuwe routeringsmigratie wist de vastgelopen Alpha-wachttijd en probeert deze route onmiddellijk.

Versie 45 verandert bewust de eerdere local-only opslaggrens. De canonieke private app bewaart nu naast de lokale browserwerkkopie één volledige schema-4-backup per Cloudflare Access-identiteit in D1. De Worker valideert het Access-JWT opnieuw, begrenst en valideert de payload, gebruikt atomische revisies voor writes en houdt een korte herstelhistorie bij. Een leeg nieuw apparaat laadt de centrale versie automatisch; lokale wijzigingen worden gebundeld teruggeschreven. Twee bestaande onafhankelijke kopieën of gelijktijdige wijzigingen leiden tot een zichtbare keuze en nooit tot een stille overschrijving. De browser kan een lokaal bestand niet zonder gebruikersactie lezen, dus een bestaand `portfolio.json` wordt één keer via de normale importpreview ingelezen en daarna automatisch gesynchroniseerd. De D1-rijlimiet maakt 1,75 MB de veilige bovengrens voor één centrale volledige backup; de bestaande portfolio-import blijft daar ruim onder.

Versie 47 vervangt de tijdens review afgewezen v46-aanname dat een first-party Cloudflare Access-cookie betrouwbaar in een cross-site fetch kan worden hergebruikt. Dat faalt terecht in Safari, privémodi en browsers met cookiepartitionering. De definitieve koppeling opent de canonieke Access-route daarom top-level en geeft daarna een random 256-bits apparaattoken via het fragment van de exact vaste Sites-terugkeer-URL. Alleen de SHA-256-hash, Access-eigenaar en vervaldatum worden centraal bewaard. Een afzonderlijk custom domain serveert uitsluitend eenvoudige POST-aanvragen vanaf de vaste private Sites-origin, vereist het token voor lezen én schrijven en geeft overal elders 404. Hierdoor deelt geen browser een Access-cookie of providersleutel over origins, blijft de bestaande D1-eigenaar intact en wordt een gewone netwerkstoring niet langer als ontbrekende aanmelding gepresenteerd.

## Hoofddoel en expliciete aannames

Het hoofddoel is inzicht geven in een zelf geïmporteerde portefeuille met één private centrale synchronisatiebron, zonder brokerorders of publiek multi-user platform. De implementatie gaat uit van:

1. één vertrouwde Cloudflare Access-identiteit, met mogelijk meerdere eigen browserprofielen en apparaten;
2. één EUR-cashrekening; transacties in andere valuta bevatten een expliciete wisselkoers naar EUR en marktkoersreeksen zijn al in EUR;
3. kalenderdagreeksen van 1.095 dagen, waarbij niet-handelsdagen expliciet als doorgetrokken en niet als waargenomen zijn gemarkeerd;
4. begin-van-de-dagcashflows voor de berekening van dagrendement;
5. historische analyse als educatief hulpmiddel, niet als voorspellingsgarantie;
6. een DCA-plan als lokale boeking, niet als brokerintegratie.

Als één van deze aannames niet klopt, moet de gebruiker de uitkomst als onvolledig beschouwen.

## Architectuurbeoordeling

De scheiding in data, import, kwantitatieve analyse, ML, backtest, DCA, alerts, charts en UI is logisch en herkenbaar. De gedeelde globale trackerruntime blijft dependencyvrij; de canonieke Sites-hosting gebruikt een afzonderlijke, vastgepinde Next-/React-/vinext-/Cloudflare-bouw- en serverlaag. Nadelen zijn impliciete afhankelijkheden in de tracker, een groter deploymentoppervlak, lastiger geïsoleerd testen en het risico dat laadvolgorde onderdeel van de architectuur wordt.

De kerngegevensstroom is nu:

```text
bestand / ingebouwde geplande of handmatige koerscall
            |
       validatie + normalisatie
            |
 niet-schrijvende preview + bevestiging
            |
 asset + gedateerde marktserie + kwaliteit
            |
   schema-v4-events + cashledger
            |
 kostbasis + externe flows + reconciliatie
            |
   atomaire localStorage-opslag
            |
 centrale D1-revisie + optionele JSON-herstelkopie
            |
 portefeuille + TWR / XIRR
            |
 kwaliteitsgate (minimaal 90% bron-gedekt)
            |
 ML / backtest / risico / DCA-simulatie
```

Een toekomstige grotere versie hoort klassieke globals te vervangen door ES-modules en een kleine repositorylaag voor opslag en migraties. Voor de huidige schaal is die verbouwing P2: nuttig, niet nodig om de aangetroffen kritieke fouten te sluiten.

## Bevindingen en uitvoering

| Prioriteit | Bevinding | Uitgevoerde maatregel | Status |
|---|---|---|---|
| P0 | Identieke JSON-herimport kon lege assetdefinities bewaren, waardoor reload assets verloor | Elke import bouwt en bewaart volledige assetdefinities; regressietest herimporteert en simuleert reload | Afgerond |
| P0 | Trades en externe inleg waren hetzelfde, waardoor verkopen/herbalanceren rendement en cash verkeerd beïnvloedden | Eén eventledger met afzonderlijke effecten, cash en externe flows; interne trades zijn resultaatneutraal voor inleg | Afgerond |
| P0 | Gereconstrueerde Brownian-bridge-data voedde ML, backtests en advies en kon toekomstige ankers bevatten | Driewaardige koerskwaliteit per dag; analyse-gates op 90% bron-gedekte waarden; reconstructie alleen nog als zichtbare grafiek | Afgerond |
| P0 | Positionele koersarrays werden bij een latere appstart opnieuw aan “vandaag” gekoppeld en verschoven daardoor ongemerkt in de tijd | Marktseries hebben een expliciete begindatum; runtimegrid en opgeslagen/live historie worden op kalenderdatum geprojecteerd; legacyreeksen migreren fail-closed | Afgerond in versie 17 |
| P0 | Backup was niet volledig herstelbaar en bewaarde marktdata niet datumvast | Backup-schema 4 omvat ledger, reconciliatie en gedateerde marktseries met kwaliteit; schema 2/3 migreert waarderingsneutraal en met onbetrouwbare legacykoersen uitgesloten van analyse | Afgerond |
| P0 | Import kon gedeeltelijk opgeslagen toestand achterlaten | Meervoudige localStorage-mutaties hebben verificatie en rollback | Afgerond binnen localStorage-beperkingen |
| P0 | Geïmporteerde/externe tekst kon via `innerHTML` uitvoerbaar worden | Normalisatie, HTML-escaping op dynamische hotspots, strikte kleuren/id's, CSP en gevalideerde opgeslagen regels | Afgerond voor bekende invoerpaden |
| P0 | Privacytekst ontkende externe verzoeken; fonts en koersen gingen automatisch naar derden | Externe fonts verwijderd; UI/README benoemen de standaard actieve koersproviders en de volledige opt-out expliciet | Afgerond; standaard gewijzigd in versie 22 |
| P1 | Publieke CORS-proxy's zagen tickers en vormden een supply-chain/availability-risico | Proxy's verwijderd; directe Yahoo-call faalt gesloten bij CORS | Afgerond |
| P1 | Vreemde valuta kon bij FX-fout als EUR worden gelabeld | Asset wordt niet geregistreerd zonder geldige EUR-conversiereeks | Afgerond |
| P1 | Model-arena normaliseerde op alle data en testte één holdout | Vier expanding-window folds; elke fold bepaalt scaler en modellen uitsluitend uit training | Afgerond |
| P1 | “Zekerheid” en “80%-betrouwbaarheidsinterval” waren niet gekalibreerd | UI noemt signaalsterkte en indicatieve residuband | Afgerond |
| P1 | 365-daags grid werd met 252 geannualiseerd en 504 kalenderdagen heette twee jaar | Centrale factor 365; backtest/covariantie gebruiken 730 kalenderdagen | Afgerond |
| P1 | CSV-dedupe liet legitieme orders met gelijk aantal/dag verdwijnen | Broker-id primair; fallback bevat richting, aantal, prijs en transfertype | Afgerond |
| P1 | Fees, belasting, dividend, rente, splits en transfers ontbraken als volwaardige gebeurtenissen | Schema-v4-normalisatie, cashimpact, gemiddelde kostbasis, gerealiseerd resultaat en expliciete transferwaarde | Afgerond voor ondersteunde events |
| P1 | Meer verkopen/transfereren dan aanwezig werd stil naar nul geklemd | Ongeldige events worden fail-closed genegeerd, zichtbaar gemeld en door het handmatige formulier vooraf geblokkeerd | Afgerond |
| P1 | Formeel geldgewogen rendement ontbrak | XNPV/XIRR met exacte datums, 365-dagenconventie, hybride rootfinding en referentietests | Afgerond |
| P1 | Geen controle of de lokale ledger nog met de broker aansloot | Lokale brokerstand per asset en cash, toleranties, verschilrapport en opname in backup-schema 4 | Afgerond |
| P1 | Brokerimports verloren fees en maakten van assettransfers gewone trades | DEGIRO-fees/belasting, Bitvavo-cashfunding, assettransfers en stakingrewards worden afzonderlijk geboekt | Afgerond voor ondersteunde kolommen |
| P1 | De tolerante JSON-scanner maakte een onbekend type stil tot koop en liet onherkende rijen verdwijnen | Rijdiagnostiek en verplichte preview; onbekende of ontbrekende richting wordt afgewezen en iedere aanname wordt zichtbaar | Afgerond in versie 19 |
| P1 | DEGIRO-import was NL-specifiek, kon een vreemde notatiekoers als EUR boeken en gebruikte een persoonsgebonden ISIN-tabel | NL/EN-kolomaliassen; alleen expliciete EUR-waarde/factor; koppeling uitsluitend via asset-ISIN, anders blijft de ISIN zichtbaar als onbekend instrument | Afgerond in versie 19 voor gedocumenteerde kolommen |
| P1 | Bitvavo split-exports konden funding missen en crypto-fees verdwijnen | Funding wordt ook in de bestaande ledger gezocht; zonder funding blokkade; latere funding corrigeert externe trades na preview; fee in de verhandelde crypto corrigeert aantal en EUR-kost | Afgerond in versie 19 |
| P1 | Transferwaardering kon gereconstrueerde koersen als externe inleg gebruiken | Automatische transferwaarde vereist exact op die datum een waargenomen koers; anders wordt de volledige CSV-import zonder mutatie geblokkeerd | Afgerond in versie 19 |
| P1 | Watch-only assets verdwenen door verkeerde laadvolgorde | Assetdefinities laden vóór de watchlist | Afgerond |
| P1 | Toegevoegde assets hadden geen betrouwbare vervolgverversing; dynamische CoinGecko-ID’s gingen bij reload verloren | CoinGecko-ID persistent; single-flight uurcontrole bij open/focus/online; aandelen providerbewust dagelijks in begrensde batches; geverifieerde openbare EUR-reeksen worden strikt begrensd via de private edgecache tussen browsers gedeeld; bron- en ophaaltijd zichtbaar; observaties datumvast opgeslagen | Afgerond binnen browser- en providerbeperkingen |
| P1 | DCA kon toekomstige data gebruiken en fictieve koersen boeken | Historisch venster eindigt exact op uitvoerdag; openstaande termijn wacht vanaf de vervaldatum op de eerste waargenomen koers | Afgerond |
| P1 | Stilstaande koersdata werd zonder peildatum als actuele portefeuillewaarde gepresenteerd | Laatste bronkoersdatum per positie zichtbaar; carried-venster begrensd op 1/4 dagen; actuele rendementen en analyses sluiten daarna fail-closed | Afgerond in versie 18 |
| P1 | Assetdetail toonde een dagrendement zonder dezelfde kwaliteitsgate als het dashboard | Dagresultaat vereist in beide schermen twee opeenvolgende waargenomen koersen | Afgerond in versie 17 |
| P1 | Verwijderen of wijzigen van transacties kon gecachte TWR-resultaten laten staan | Centrale invalidatie wist portefeuille, TWR, frontier en backteststate | Afgerond in versie 18 |
| P1 | Modals misten Escape, focuslus en dialoogsemantiek | ARIA, Escape, focus trap, focusherstel en live toast; activerende knoppen worden expliciet doorgegeven omdat WebKit een geklikte knop niet altijd focust | Afgerond voor transactie-, importpreview- en opdrachtmodal |
| P1 | Geen tests of CI | 88 Node-tests, publieke-buildvalidator en afzonderlijke GitHub Actions-checks voor regressie en browser-E2E | Afgerond |
| P1 | Kritieke gebruikersflows en schemaherstel waren niet in echte browsers getest | Synthetische Playwright-flows voor lege staat, preview zonder mutatie, schema 2/3/4, toetsenbord, analyses, netwerkgrens en service-workerupgrade in Chromium, Firefox en WebKit | Afgerond in versie 21 |
| P1 | Legacy Pages publiceerde vanuit de repository-root en `main` had geen verplichte kwaliteitsgrens | Fail-closed artifact met 15 expliciete runtimebestanden; Pages uploadt alleen `dist/`; `test` en `browser-e2e` zijn verplichte actuele checks en force-push/verwijderen zijn geblokkeerd | Afgerond in versie 21 |
| P1 | De eerste Sites-versies liepen buiten CI en werden vanuit nog niet gepushte commits gepubliceerd | Sites is de enige canonieke productieomgeving; exact broncommit, allowlist, serverartifact, HTTP-headers en een eigen CI-build zijn verplicht; Pages wordt uitgefaseerd | Afgerond in versie 31 |
| P1 | Een gedownloade JSON-back-up bleef niet gekoppeld en Firefox schakelde automatische back-up volledig uit | Eén expliciet gekozen File System Access-handle in Chromium; in Firefox/WebKit een afzonderlijke downloadbare JSON-herstelkopie in IndexedDB; canonieke schema-4-payload, seriële writes en zichtbare status; lokale opslag blijft leidend | Afgerond in versie 25 en cross-browser gemaakt in versie 27 |
| P1 | Kalenderweekenden verlaagden gemengde aandelen/cryptocorrelaties kunstmatig en voedden de frontier met ongelijke observaties | Correlatie en frontier gebruiken gezamenlijke waargenomen intervallen, minimaal 60 samples en annualisatie op feitelijke observatiefrequentie; UI toont de sample | Afgerond in versie 20 |
| P1 | Inzichten, wegingalerts en stress gebruikten verschillende noemers en stress negeerde cash | Centrale allocatieberekening inclusief cash; HHI bevat cash als bucket, alerts delen dezelfde noemer en cash blijft ongewijzigd in stress | Afgerond in versie 20 |
| P2 | Eén dashboardrender bouwde de volledige 1.095-daagse ledger herhaaldelijk op | Portefeuille, posities, externe flows, TWR, dag-P&L en alerts kunnen dezelfde expliciete ledger hergebruiken; regressietest bewaakt één build | Afgerond in versie 20 |
| P2 | Dynamische assetnamen in frontieradvies en AI-observaties vertrouwden alleen op ingestnormalisatie | Dynamische namen en signaallabels worden ook op het uiteindelijke `innerHTML`-renderpunt ge-escaped | Afgerond in versie 20 |
| P2 | Service worker cachete ook foutresponses | Alleen succesvolle same-origin-responses worden gecachet; expliciete offline 503 | Afgerond |
| P2 | Toekomstige transacties werden door indexclamping stil op vandaag verwerkt | Formulier en imports weigeren toekomstige datums; bestaande rijen worden overgeslagen met een zichtbaar ledgerprobleem | Afgerond in versie 18 |
| P2 | Reconciliatie flagde verschillen kleiner dan de getoonde zevende decimaal | Assettolerantie gelijk aan een halve eenheid op de laatste getoonde decimaal; cash blijft ± € 0,01 | Afgerond in versie 19 |
| P2 | Frankfurter was de enige koerscall zonder timeout | Gedeelde directe JSON-fetch met AbortController en tiensecondenlimiet | Afgerond in versie 19 |
| P2 | Watchlist en terugkerende brokerimport waren verstopt in lange pagina’s | Watchlist direct onder dashboard-KPI’s; DEGIRO/Bitvavo-kaarten met juiste CSV-keuze, overlap/dedupe-uitleg en laatste-importstatus | Afgerond in versie 25 |
| P2 | Asset Analyse, Backtest en Inzichten namen drie hoofdmenu-items in en deelden hun context niet | Eén Analyse-hoofditem met Asset-, Strategie- en Portefeuille-subtabs; gedeelde assetcontext en toetsenbordnavigatie | Afgerond in versie 25 |
| P2 | Transacties mengde echte ledgerproblemen, een nog niet ingestelde reconciliatie en een blijvend importverslag | Ledgerproblemen inklapbaar met hersteladvies en boekingsfocus; reconciliatie standaard neutraal; importverslag inklapbaar en verbergbaar | Afgerond in versie 25 |
| P3 | De app ondersteunde uitsluitend een donker thema | Flitsvrije systeem-/licht-/donkerkeuze, lokale persistentie, aangepaste browserkleur en thema-afhankelijke SVG-/canvasweergave | Afgerond in versie 26 |

## Cybersecurity en privacy

Positief zijn de local-first werkkopie met private centrale synchronisatie, CSP, zichtbare volledige netwerk-opt-out, de dependencyvrije trackerruntime, gesloten valutafouten, maximale importgroottes en gevalideerde opslagobjecten. De validator controleert dat bekende privépaden niet onder versiebeheer staan en de deployment kopieert alleen individueel toegestane trackerbestanden naar een schone artifactmap. De private Sites-laag voegt echte HTTP-headers, een reproduceerbare serverbuild, Access-afscherming, tweede JWT-validatie en per-identiteit D1-scheiding toe.

Resterende risico's:

- `localStorage` is niet versleuteld, origin-breed en leesbaar voor iedere succesvolle same-origin scriptinjectie. CSP verkleint dit risico, maar is geen encryptie.
- De Sites-worker zet CSP met `frame-ancestors`, `nosniff`, referrer-, permissions-, opener- en resourcebeleid als HTTP-headers. Dit verkleint de browseraanvalsvlakken maar versleutelt `localStorage` niet.
- De centrale API is beperkt tot één Access-identiteit per rij en voorkomt conflicten, maar heeft geen gebruikersbeheer-UI, deelrechten of volledige audittrail. Maak haar niet multi-user zonder backend- en threat-modelherontwerp.
- Centrale opslag is begrensd op 1,75 MB per volledige backup vanwege de D1-rijlimiet. Een uitzonderlijk grote historie blijft lokaal en zichtbaar als synchronisatiefout totdat zij wordt opgeschoond of de opslagindeling wordt opgesplitst.
- De Sites-wrapper voegt vastgepinde build- en runtimepakketten toe. Lockfile, CI-build en artifactcontrole beperken het risico, maar afhankelijkheden en platformupdates blijven een extra supply-chainoppervlak ten opzichte van de losse tracker.
- Externe koersdiensten kunnen uitvallen, CORS wijzigen of een verkeerd symbool teruggeven. Valuta wordt gevalideerd, maar tickeridentiteit zonder ISIN/beurs blijft ambigu.
- De ledger heeft één EUR-cashrekening, geen afzonderlijke valutarekeningen. Een verkeerde handmatige FX-rate blijft een invoerfout die reconciliatie alleen indirect kan blootleggen.
- Een open browsertab is geen scheduler: timers kunnen worden vertraagd of gepauzeerd en stoppen volledig wanneer de app gesloten is. Gegarandeerde achtergrondverversing vereist een backend of worker.
- Gratis Alpha Vantage-data is eindedagdata en heeft een laag dagelijks verzoekbudget; de app noemt aandelenkoersen daarom niet realtime en ververst ze automatisch hooguit dagelijks.
- Een lokaal backupbestand is platte financiële JSON. Beveiliging daarvan ligt bij bestandssysteem, gebruiker en eventuele schijfversleuteling.
- Automatisch schrijven naar hetzelfde externe backupbestand is afhankelijk van de File System Access API en blijvende browsertoestemming. Firefox, WebKit en streng beheerde profielen gebruiken een afzonderlijke IndexedDB-herstelkopie met handmatige download; die is origin-gebonden en verdwijnt bij het wissen van alle websitedata. Een ingetrokken recht of opslagfout wordt zichtbaar gemeld en tast `localStorage` niet aan.
- Eerder verwijderde gevoelige Git-objecten kunnen nog in lokale reflogs of onbereikbare objecten bestaan. Geschiedenis opschonen is destructief en valt buiten automatische uitvoering; doe dit alleen na backup en expliciete keuze, en roteer een remote indien die objecten ooit zijn gepusht.

## Functionele evaluatie

De kernworkflow — importeren, ledger opbouwen, waarderen, reconciliëren en backuppen — is nu coherent. Het dashboard telt cash mee, toont XIRR naast TWR wanneer de datakwaliteit dat toelaat en maakt fees, inkomsten en gerealiseerd resultaat zichtbaar. De watchlist en periodieke brokerupdate staan eerder in de gebruikersstroom; analyseonderdelen vormen één herkenbare werkruimte. Interne herbalancering verandert de externe inleg niet. Een onmogelijke verkoop, transfer of split verdwijnt niet stil in de berekening maar wordt geweigerd of gemeld.

Niet opgelost of bewust beperkt:

- complexere corporate actions zoals fusies, spin-offs, symboolwijzigingen en return-of-capital ontbreken;
- kostbasis gebruikt één gewogen gemiddelde; FIFO/LIFO, lots en fiscale jaarrapportage ontbreken;
- multi-currency cashrekeningen en historische FX-reeksen ontbreken;
- ticker naar beurs/ISIN-resolutie blijft heuristisch wanneer metadata ontbreekt;
- DCA voert geen brokerorder uit;
- candlestick open/hoog/laag wordt afgeleid uit slotkoersen en is duidelijk als indicatief gelabeld;
- een browserquota- of storagepolicyfout kan opslag alsnog verhinderen, hoewel gedeeltelijke writes worden teruggedraaid.

## Tests en deployment

De Node-regressiesuite controleert onder meer de canonieke automatische-backuppayload inclusief doelallocaties, persistente wijzigingssignalen, veilige legacy-DCA-migratie, v3→v4-transactiemigratie, interne herbalancering, fees/dividend/kostbasis, realized P&L, splits, transfers, oversell-beveiliging, reconciliatie, XIRR en schema-2/3/4-backupherstel. Datumregressies bewaken datumvaste marktdata, het 1/4-daagse actualiteitsvenster en zomer-/wintertijd. Importtests bewijzen dat JSON-, CSV- en backuppreviews niets muteren. Nieuwe synchronisatietests bewaken D1-revisies, cross-originafwijzing, Accessvereisten, eerste centrale opslag, herstel op een nieuw apparaat en expliciete conflicten. Kwantitatieve tests bewaken feature-specifieke waarnemingsgrenzen, gezamenlijke intervallen, doelallocatie-afwijking, marktfrequentie, cashweging, cashgedempte stress en één ledgerbuild voor gedeelde afleidingen. Daarnaast blijven koersdefaults, opt-out, providerlimieten, de origin-beperkte lokale koersbrug, de strikt gevalideerde gedeelde marktcache, walk-forward-arena, syntaxis, Sites-headers en statische security-/cache-eisen gedekt.

Playwright bevat twaalf logische gebruikersscenario's. Over Chromium, Firefox en WebKit worden 30 tests uitgevoerd en zijn zes browserspecifieke varianten bewust overgeslagen. De tests gebruiken uitsluitend synthetische fixtures en providerantwoorden, melden iedere page-/console-exception, negeren alleen WebKits bekende Yahoo-CORS-consolegeruis en falen op requests buiten de expliciet goedgekeurde koersprovider-origins. Ze bewijzen tevens dat de themakeuze behouden blijft, beide automatische back-uproutes na wijzigingen actuele schema-4-JSON schrijven, de Firefox-route zowel via HTTP als rechtstreeks via `file://` werkt en reload en download doorloopt, dat de mobiele lay-out geen horizontale pagina-overloop veroorzaakt en dat Analyse-subnavigatie, broker-CSV-begeleiding, neutrale reconciliatiestatus en schema-4-data correct functioneren.

GitHub Actions levert drie gescheiden controles: `test` voor Node en bronvalidatie, `sites-build` voor het reproduceerbare productieartifact en `browser-e2e` voor de drie browsers. De Sites-build bundelt exact dezelfde allowlist in de securityworker, controleert serverentrypoint, hostingmetadata, privépaden en cachebeleid en bewaart het artifact zeven dagen voor diagnose. De Pages-workflow is verwijderd. Productie wordt uitsluitend privé op Sites gepubliceerd vanuit exact de gepushte en gevalideerde commit; de worker voegt de projectgestuurde securityheaders toe.

## Vervolgplan

1. **P1 — instrumentidentiteit:** ISIN + beurs + quotevaluta als primaire sleutel; ticker alleen als label/zoekterm. Voeg gecontroleerde symboolmigraties toe zonder historische breuk.
2. **P1 — fiscale lots en corporate actions:** optionele FIFO/lots, return-of-capital, fusies en spin-offs met expliciete kostbasisregels.
3. **P2 — multi-currency ledger:** afzonderlijke cashrekeningen en gevalideerde historische FX-bronnen in plaats van één handmatige rate per event.
4. **P2 — opslagmigratie en modulegrenzen:** opgesplitste centrale marktgeschiedenis voor uitzonderlijk grote portfolios, lokale IndexedDB-cache met checksums, optionele versleutelde backup, ES-modules en expliciete provideradapters.
5. **P2 — operationele borging:** periodieke live-smokechecks, providercontracttests, dependency-updates en een terugkerende gedocumenteerde backup-/restoreoefening.

Automatische bestandsbackup, browser-E2E, een fail-closed Sites-artifact, HTTP-securityheaders, expliciete analysedatacontracten en de verplichte mergegrens zijn nu uitgevoerd. De kern bevat bewust geen automatisch beleggingsadvies meer. De eerstvolgende investering hoort instrumentidentiteit te zijn; dat vermindert het risico op een correcte berekening voor het verkeerde effect meer dan verdere modelverfijning.
