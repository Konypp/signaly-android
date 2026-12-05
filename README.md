# Signály (Android)

Aplikace pro Android, která sleduje vybrané páry na Bybitu, kreslí graf s indikátory a zónami
a upozorní na signály. Neobchoduje a nepotřebuje API klíče: bere jen veřejná tržní data.

## Instalace
1. Stáhni nejnovější `signaly-*.apk` ze sekce **Releases** tohoto repozitáře (nebo z vlákna v Claude).
2. V telefonu ho otevři. Android se zeptá, jestli povolit instalaci z tohoto zdroje: povol.
3. Po spuštění povol upozornění.

Od verze 1.0.6 se APK podepisuje stále stejným klíčem (uloženým v cache GitHub Actions), takže nové verze jdou instalovat přes starou. Kdyby GitHub cache smazal (po 7 dnech bez sestavení), je potřeba jednou odinstalovat; seznam párů a alarmy přeneseš přes Upozornění → Záloha.

## Aktualizace
Aplikace jednou za 6 hodin (a při spuštění) zkontroluje nejnovější Release v tomto repozitáři.
Když najde novější verzi, ukáže lištu „Aktualizovat“: APK se stáhne a Android nabídne instalaci (jedno klepnutí).
Funguje jen, když je repozitář veřejný (je od 5. 12. 2026).

## Jak to funguje
- `app/src/main/assets/web/` – rozhraní (graf, seznam párů, výběr párů z Bybitu). Stejná stránka běží i v prohlížeči.
- `logic.js` – výpočty signálů a zón. `Signals.java` – totéž v Javě pro kontrolu na pozadí (výsledky ověřené 1:1 na BTC 2023–2026).
- `ScanJob` – Android každých ~15 minut (i se zavřenou aplikací) stáhne svíčky sledovaných párů a pošle upozornění na nový signál.
  Při úspoře baterie to Android může zdržet; pomůže vypnout optimalizaci baterie pro Signály.

## Co je backtestované
| Pravidlo | Stav |
|---|---|
| Donchian 55/20 long | backtest BTC 1D 2018–2026: CAGR 23 %, Sharpe 0,72, max. propad −53 % |
| FVG pullback long (cíl 2R) | backtest BTC 1D 2018–2026: CAGR 14 %, Sharpe 0,77, max. propad −25 % |
| Short verze obou | netestováno, v upozornění označeno |
| S/R, order blocky, FVG zóny, EMA, RSI | jen vizuální |

## Sestavení
GitHub Actions (`.github/workflows/build.yml`) sestaví podepsané APK při každém pushi do `main`.
Volitelná tajemství repozitáře pro stálý podpis (aktualizace bez odinstalace): `SIGNING_KEYSTORE` (keystore v base64, alias `signaly`) a `KEYSTORE_PASSWORD`. Bez nich se APK podepíše dočasným ladicím klíčem.
