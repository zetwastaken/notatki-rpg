# Notatki RPG

Wspólne notatki i interaktywne mapy do sesji RPG. Jedna osoba uruchamia serwer, a reszta drużyny dołącza przez przeglądarkę na komputerze lub telefonie. Notatki są zwykłymi plikami Markdown, które można otwierać również w Obsidianie.

## Start i stop

Na macOS i Linuksie uruchamiaj skrypty z terminala w katalogu repozytorium. Przed pierwszym startem przygotuj plik `.env` i katalogi według instrukcji poniżej.

| Działanie | Polecenie |
| --- | --- |
| Zaktualizuj, zbuduj i uruchom | `./start.sh` |
| Zatrzymaj i usuń kontener | `./stop.sh` |
| Sprawdź stan i logi | `docker compose ps` lub `docker compose logs -f atlas` |

W klonie repozytorium `start.sh` aktualizuje bieżącą gałąź poleceniem `git pull --ff-only`. Następnie buduje obraz `notatki-rpg:latest`, czeka na gotowość serwera i podaje jego adres. Na komputerze z pulpitem skrypt może też otworzyć przeglądarkę. Na macOS te same skrypty uruchomisz z Findera przez [start.command](start.command) i [stop.command](stop.command).

Jeśli chcesz ręcznie zbudować obraz z bieżących plików, użyj `docker compose up -d --build --wait atlas`.

## Pierwsze uruchomienie z własną kampanią

Potrzebujesz Dockera z Compose v2 na komputerze, który będzie hostem. Gracze potrzebują przeglądarki. Docker buduje aplikację i instaluje składniki potrzebne do eksportu PDF.

1. Pobierz lub sklonuj repozytorium. Obok niego utwórz katalog `kampania`, a w nim `notatki`, `mapy` i `config`. Możesz też użyć istniejących katalogów, w tym wspólnego folderu w sejfie Obsidiana.
2. Skopiuj [`.env.example`](.env.example) do `.env` i wpisz ścieżki. Ścieżki względne zaczynają się w katalogu repozytorium.

   ```dotenv
   PLAYER_DIR=../kampania/notatki
   MAP_DIR=../kampania/mapy
   ATLAS_CONFIG_DIR=../kampania/config
   PORT=3000
   ```

3. Umieść plik PNG w `MAP_DIR` i utwórz `maps.json` w `ATLAS_CONFIG_DIR`. Poniższy przykład używa pliku `okolica.png` o proporcjach 4:3. Więcej map dodasz jako kolejne wpisy na liście.

   ```json
   [
     {"id": "okolica", "title": "Okolica", "source": "okolica.png", "width": 1600, "height": 1200}
   ]
   ```

4. Jeśli chcesz używać listy profili, przygotuj `profiles.json` przed pierwszym startem. Możesz skopiować [przykładowy plik](config/profiles.json) do swojego katalogu konfiguracji i wpisać nicki oraz kolory drużyny. Przy nowej kampanii bez tego pliku gracze podają własne nicki.
5. Uruchom serwer i otwórz [http://localhost:3000](http://localhost:3000). Graczom w tej samej sieci podaj adres IP komputera z serwerem oraz port, np. `http://192.168.1.20:3000`. Jeśli ustawisz inny `PORT`, użyj go w obu adresach.

Katalogi muszą już istnieć, a proces w kontenerze musi mieć prawo zapisu do `PLAYER_DIR`. Jeśli na Linuksie lub macOS uruchamiasz Compose ręcznie i masz problem z zapisem, ustaw w `.env` wartości `ATLAS_UID` i `ATLAS_GID` z poleceń `id -u` i `id -g`. Stan aplikacji sprawdzisz pod `/api/health`.

Profile służą do przypisywania kolorów i autorstwa. Każda osoba z dostępem do serwera może edytować udostępnione dane. Uruchamiaj aplikację w zaufanej sieci lokalnej.

## Korzystanie z aplikacji

- **Notatki** — twórz pliki i foldery, przełączaj edytor między trybami **Na żywo** i **Markdown** oraz wpisuj `[[`, aby zobaczyć podpowiedzi linków. Wyszukiwarka otwiera notatkę w miejscu trafienia. **Autorzy** pokazują przy tekście osoby, które ostatnio go edytowały, a **⋯ → Historia** pokazuje zapisane zmiany.
- **Zdjęcia** — w edytorze wybierz **Wstaw → Zdjęcie** albo wklej obraz ze schowka. Plik trafia do pierwszego katalogu z `assetDirectories` lub do `Załączniki RPG`, a notatka dostaje odsyłacz Markdown zgodny z Obsidianem. Obsługiwane są PNG, JPEG, WebP, GIF i AVIF do 25 MB na plik.
- **Mapy** — przez **＋ Dodaj** wstawiaj znaczniki, trasy, obszary lub podpisy. Łącz zaznaczenia z notatkami i przełączaj ich widoczność w panelu **Warstwy**. Nowe zaznaczenia domyślnie mają kolor profilu.
- **Profile** — wybrany profil wraca na tej samej przeglądarce i pod tym samym adresem aplikacji. Jeśli lista profili jest włączona, na nowym urządzeniu wybierz ponownie ten sam profil, aby zachować kolor i autorstwo. Motyw jasny lub ciemny zapisuje się w przeglądarce.
- **PDF** — w menu **⋯** katalogu notatek wybierz **Eksportuj wiedzę do PDF**. Plik zawiera spis treści, odnośniki wewnętrzne, notatki rozpoczynające się od nowych stron oraz mapy z naniesionymi zaznaczeniami.

W menu **⋯** notatki lub zaznaczenia wybierz **Kopiuj link**. Przycisk **#** w podglądzie kopiuje link do konkretnego nagłówka. Osoba, która otworzy link z czatu, trafi we wskazane miejsce po wybraniu profilu. Jeśli używasz `localhost`, aplikacja poprosi o adres serwera używany przez drużynę.

Aby zmienić nazwę lub folder notatki, wybierz **⋯ → Zmień nazwę lub przenieś**. Aplikacja aktualizuje odsyłacze w notatkach i na mapach. Wcześniej skopiowane linki do notatki i jej nagłówków otworzą nową ścieżkę, a poprzednia jest nadal przypisana do tej notatki.

W **Historii** rozwiń wpis i sprawdź podgląd **Przed / Po**. Jeśli pełna treść jest dostępna, możesz przywrócić wybraną wersję. Przywrócenie zapisuje się jako osobny wpis, z którego można wrócić do poprzedniej treści.

Na mapie wybierz **Na żywo**, żeby pokazać drużynie wybrane miejsce. **Wskaż** pokazuje kolorowy wskaźnik, **Rysuj** pozwala szkicować palcem lub myszą, a **Przesuń** oddaje sterowanie mapą. Po wybraniu **Dołącz do pokazu** gracz zobaczy potwierdzenie połączenia i mapę prowadzącego. Gdy prowadzący przełączy mapę, widzowie oglądający pokaz przejdą na nową mapę. Z notatek można wrócić przyciskiem **Wróć do pokazu**. Tymczasowe kreski znikają przy zmianie mapy lub zakończeniu pokazu.

## Pliki i kopie zapasowe

Zachowaj kopię całego `PLAYER_DIR` oraz katalogów z mapami i konfiguracją. `PLAYER_DIR` zawiera pliki Markdown, przekierowania notatek (`.atlas-note-moves.json`), profile (`.atlas-players.json`), historię (`.atlas-history/`), kosz (`.atlas-trash/`) i zaznaczenia (`_map-overlays/`). Dane przetrwają usunięcie kontenera. Usuniętą notatkę można przywrócić, przenosząc ją z kosza do pierwotnego folderu.

- **Mapy** — `MAP_DIR` jest montowany tylko do odczytu. Zmieniaj `title` swobodnie, a `id` zachowaj, aby przypisane zaznaczenia pozostały na mapie. Podmiana PNG pod tą samą nazwą zachowa ich pozycje, jeśli obraz ma ten sam kadr, orientację i proporcje.
- **Profile** — `profiles.json` ustala listę przy jej inicjalizacji. Po zapisaniu listy aplikacja wczytuje ją z `.atlas-players.json` i zachowuje zmiany kolorów wprowadzone przez graczy.
- **Obsidian** — udostępnij folder przeznaczony dla drużyny. Unikaj jednoczesnego zapisu tej samej notatki w Obsidianie i przeglądarce. Przykładowy [`players.example.json`](config/players.example.json) pokazuje ustawienia katalogów załączników i szablonów. Skopiuj go jako `players.json` do swojego katalogu konfiguracji. Jeśli wikilinki wskazują ścieżki od głównego katalogu sejfu, wpisz w `vaultPrefix` ścieżkę od sejfu do `PLAYER_DIR`.
- **Zmiany konfiguracji** — po edycji plików JSON użyj `docker compose restart atlas`. Po zmianie `.env` uruchom ponownie `docker compose up -d --wait`, aby Compose zastosował nowe ustawienia.

### Własne tło interfejsu

Zapisz plik JPEG jako `web/assets/campaign-background.jpg` i przebuduj obraz poleceniem z sekcji **Start i stop**. Aplikacja użyje zdjęcia pod mapami i w podglądzie notatek. Git pomija ten plik. Bez niego aplikacja używa gradientów.

## Wersja demonstracyjna

Przykładowe notatki i mapy wygenerujesz w osobnym katalogu za pomocą Node.js 26. Po pierwszym poleceniu ustaw `PORT=3001` w `.atlas-test/compose.env` i uruchom demonstrację pod adresem [http://localhost:3001](http://localhost:3001).

```sh
node scripts/fixtures.mjs
docker compose --env-file .atlas-test/compose.env -p notatki-rpg-demo up -d --wait
```

Aby ją zatrzymać, użyj `docker compose --env-file .atlas-test/compose.env -p notatki-rpg-demo stop`.

## Testy

Na Node.js 26 uruchom poniższe polecenia. Playwright testuje widok desktopowy i mobilny z własnym tymczasowym katalogiem danych.

```sh
npm ci
npm test
npx playwright install chromium webkit
npm run test:e2e
```

## Licencja

Projekt jest udostępniany na [licencji MIT](LICENSE). Biblioteki zewnętrzne i materiały kampanii podlegają swoim licencjom.
