# Notatki RPG

Wspólne notatki i interaktywne mapy do sesji RPG. Gracze dołączają przez przeglądarkę i wybierają profil. MG może otworzyć te same pliki Markdown w Obsidianie.

## Start i stop

- **Start.** Uruchom Docker Desktop i otwórz [start.command](start.command) w Finderze lub wpisz `./start.command` w Terminalu. Skrypt uruchomi serwer i otworzy aplikację w przeglądarce.
- **Stop.** Otwórz [stop.command](stop.command) w Finderze lub wpisz `./stop.command` w Terminalu. Skrypt zatrzyma usługę i usunie jej kontener. To samo robi `docker compose rm --stop --force atlas`.

Notatki, historia, profile i zaznaczenia na mapach są zapisywane na Macu w `PLAYER_DIR`. Przy kolejnym starcie Docker odtworzy kontener z dostępem do tych danych.

## Pierwsze uruchomienie

1. Uruchom Docker Desktop. Aby zacząć na osobnym vaulcie, uruchom `node scripts/fixtures.mjs` na Node.js 26. Próbka trafia do `.atlas-test/vault`, a zastępcze mapy do `.atlas-test/maps`. Powtórne uruchomienie zachowuje istniejące pliki.
2. Skopiuj `.env.example` do `.env` i uzupełnij `PLAYER_DIR` oraz `MAP_DIR`. Przy testowaniu można użyć `.atlas-test/compose.env` jako wzoru. `PLAYER_DIR` wymaga jawnego wskazania istniejącego katalogu zapisu.
3. Uruchom `start.command`. Skrypt dopasuje UID i GID do konta Maca i poczeka, aż serwer będzie gotowy. Polecenie przebudowania obrazu po zmianie kodu jest w tabeli poniżej.

| Działanie | Polecenie |
| --- | --- |
| Start bez otwierania przeglądarki | `docker compose up -d --wait` |
| Aktualizacja kodu | `docker compose up -d --build --wait` |
| Stan i dziennik | `docker compose ps` · `docker compose logs -f atlas` |

Przy ręcznym uruchamianiu Compose wpisz do `.env` wartości `ATLAS_UID` i `ATLAS_GID` z `id -u` i `id -g`. Przy błędzie montowania sprawdź, czy oba katalogi są dostępne w Docker Desktop i czy użytkownik kontenera może pisać w `PLAYER_DIR`. Status serwera jest pod `/api/health`.

## Adres dla graczy

Na komputerze MG otwórz `http://localhost:3000`. Graczom podaj `http://<adres-IP-MG>:3000`. Zastąp port wartością z `.env`, jeżeli ustawiono inny. Adres IP Maca sprawdzisz w **Ustawienia systemowe → Wi-Fi → Szczegóły → TCP/IP** lub poleceniem `ifconfig en0` dla aktywnego interfejsu Wi-Fi. Oba urządzenia muszą być w tej samej sieci. W razie blokady sprawdź zaporę Maca oraz izolację klientów sieci gościnnej.

Każdy, kto może połączyć się z portem aplikacji, może edytować publiczne dane i wpisać dowolny nick. Udostępniaj port w zaufanej sieci lokalnej i unikaj przekierowywania go w routerze.

Przy pierwszym wejściu wybierz swój profil z listy. Po zmianie przeglądarki, urządzenia lub adresu aplikacji wybierz ten sam profil ponownie, żeby wrócić do swojego koloru i autorstwa zmian. Przez **Profil gracza** przy nicku możesz zmienić kolor lub przełączyć motyw **Jasny** i **Ciemny**. Kolor jest wspólny dla wszystkich urządzeń przypisanych do tego profilu. Motyw jest zapamiętywany przez przeglądarkę.

Aplikacja zapisuje profile i wybory przeglądarek w `PLAYER_DIR/.atlas-players.json` na dysku hosta. Profile przetrwają zatrzymanie i ponowne utworzenie kontenera z tym samym katalogiem `PLAYER_DIR`. Plik `config/profiles.json` ustala listę przy pierwszym uruchomieniu wyboru profili.

Na mapie wybierz **+ Dodaj**, aby wstawić pinezkę lub narysować kształt. Nowe zaznaczenie domyślnie używa koloru twojego profilu. Przyciskiem **Kolor rysowania** możesz wybrać inny kolor dla następnego zaznaczenia. W edycji użyj **Zmień kolor**. Zmiana opisu lub kształtu zachowuje kolor obiektu. Szczegóły zaznaczenia, **Historia mapy** i **Historia** w menu **⋯** notatki oznaczają autorów zmian kolorami ich profili. Historia notatki łączy kolejne zapisy jednej osoby, gdy przerwa między nimi wynosi najwyżej dwie minuty. Aplikacja przechowuje do 40 wpisów historii na mapę i notatkę. Historia obejmuje działania wykonane w aplikacji od włączenia profili. Identyfikatory profili i historia są przechowywane w ukrytych plikach w katalogu graczy.

## Źródła map i notatki w Obsidianie

- Ustaw `MAP_DIR` na katalog z plikami PNG własnych map kampanii. Compose montuje ten katalog tylko do odczytu.
- Ustaw `PLAYER_DIR` na uzgodniony wspólny katalog wewnątrz vaulta. Przed podłączeniem sprawdź dostępność kopii zapasowej i uprawnienia zapisu. Uwzględnij w kopii notatki, `_map-overlays/`, `.atlas-players.json`, `.atlas-history/` i `.atlas-trash/`.
- `config/maps.json` zawiera przykładową konfigurację trzech map o logicznym rozmiarze 1024 × 1024. Wpisz nazwy oraz pliki swojej kampanii. Nazwy źródeł są dopasowywane z uwzględnieniem normalizacji Unicode. Zachowaj ID map przy zmianie ich nazw wyświetlanych.
- Aby udostępnić załączniki lub szablony, skopiuj `config/players.example.json` do `config/players.json`. Wpisz ścieżki względem `PLAYER_DIR`. Załączniki z wpisanych katalogów mogą być obrazami PNG, JPEG, WebP, GIF, AVIF lub PDF. Pliki szablonów są kopiowane przy tworzeniu notatki. Katalogi załączników i szablonów są wyłączone z drzewa notatek. Zmianę konfiguracji wczytasz przez `docker compose restart atlas`.
- Obsidian otwiera dokładnie te pliki `.md`, które zapisuje aplikacja. Zmiana na dysku pojawia się przy kolejnym odświeżeniu. To samo dotyczy zmian na mapach w dwóch przeglądarkach. Bezpieczne współdzielenie jednej notatki działa przez rewizje i ręczne scalanie. Unikaj dokonywania dwóch zapisów tej samej notatki jednocześnie w Obsidianie i aplikacji, ponieważ Obsidian działa poza kolejką serwera.
- W katalogu notatek wybierz **⋯ → Nowy folder**. Możesz utworzyć go w katalogu głównym graczy lub wewnątrz istniejącego folderu. Nowy folder pojawi się również w Obsidianie i na liście przy tworzeniu notatki.
- **⋯ → Usuń notatkę** przenosi plik do kosza w `PLAYER_DIR/.atlas-trash/`. Aby odzyskać notatkę, przenieś plik z powrotem do jego folderu w `PLAYER_DIR`. Kosz zachowuje pierwotną ścieżkę wewnątrz folderu z datą usunięcia. Na Macu skrót `⌘⇧.` pokazuje ukryte foldery w Finderze.
- Podgląd obsługuje m.in. tabele, checklisty, tagi, YAML, callouty, wyróżnienia, komentarze, wikilinki, odwołania do nagłówków i bloków oraz osadzenia dostępnych notatek i obrazów. Więcej niż jedno dopasowanie nazwy wymaga podania ścieżki w wikilinku. Osadzenia mają limity głębokości i liczby oraz wykrywają cykle. Przykład tej składni znajduje się w testowym `Dziennik wyprawy.md`. Funkcje wtyczek Obsidiana, takich jak Dataview, pozostają poza zakresem.
- Jeśli Obsidian zapisuje linki względem całego sejfu, ustaw `vaultPrefix` w `config/players.json` na ścieżkę `PLAYER_DIR` względem sejfu, np. `Notatki graczy`. Aplikacja rozpozna wtedy link `[[Notatki graczy/Osada#Rynek]]` do nagłówka w udostępnionej notatce.

### Podmiana tła mapy

Podmień PNG pod tą samą nazwą. Przy zachowaniu kadru i orientacji możesz zmienić rozdzielczość. Aplikacja odświeży tło, a rysunki pozostaną w stałym układzie mapy, w pliku `_map-overlays/<id>.json`. W pliku oś `x` rośnie w prawo, oś `y` w górę i pozycja ma kolejność `[x,y]`. Leaflet używa `[y,x]`. Zmienione proporcje pokazują ostrzeżenie. Nowy kadr lub obrót mogą wymagać ręcznego dopasowania współrzędnych.

## Testy

```sh
npm ci
npm test
npx playwright install chromium webkit
npm run test:e2e
```

Playwright domyślnie uruchamia serwer z tymczasowym vaultem. Do testów osobnej instancji Docker można użyć `ATLAS_E2E_URL=http://localhost:3315 npx playwright test`. Wskaż wyłącznie instancję z danymi testowymi. Projekty Playwright obejmują Chromium na desktopie i profilu Pixel 7 oraz WebKit na profilach iPhone 13 i iPad.

### Odbiór na drugim urządzeniu w LAN

1. Na iPhonie, iPadzie i Androidzie otwórz adres LAN i wpisz nick. Sprawdź mapę w pionie i poziomie. Przesuń ją jednym palcem, przybliż dwoma palcami i narysuj trasę. Cofnij ostatni punkt i zakończ trasę.
2. Włącz edycję pinezki, zmień położenie, podpis i notatkę. Sprawdź zmianę z drugiej sesji. Użyj panelu mapy i ekranu notatki w obu orientacjach.
3. W notatce wpisz tekst z polskimi znakami, wklej tekst i zapisz z aktywną klawiaturą. Przy odłączonym Wi-Fi zmień treść lub dodaj pinezkę. Uśpij kartę, przywróć LAN i sprawdź zapis. Szkice są przypisane do przeglądarki i adresu aplikacji.
4. Otwórz `.atlas-test/vault` jako osobny vault Obsidiana. Zmień testową notatkę w aplikacji i odczytaj ją w Obsidianie. Zmień osobną linię w Obsidianie i odczytaj ją w aplikacji. Powtórz z uzgodnioną próbką publicznych notatek przed włączeniem zapisu do vaulta kampanii.

Emulacja pokrywa układ, tapnięcia, rysowanie, edycję i synchronizację. Gesty na rzeczywistym ekranie, klawiatura systemowa, zachowanie po uśpieniu oraz połączenie z drugiego urządzenia wymagają osobnego odbioru.

## Licencja

Projekt jest udostępniany na [licencji MIT](LICENSE). Biblioteki zewnętrzne i materiały kampanii podlegają swoim licencjom.
