# Niezawodne webhooki (Strapi 5)

Plugin zapisuje zdarzenia w bazie Strapi, dostarcza je asynchronicznie i udostępnia historię w panelu administracyjnym. Gwarancja dostarczenia jest **co najmniej raz**: po awarii procesu w trakcie wysyłki odbiorca może dostać to samo zdarzenie ponownie.

## Instalacja

```sh
npm install @wkaminsk/strapi-reliable-webhooks
```

Włącz plugin w `config/plugins.ts` według przykładu niżej. Kod źródłowy jest dostępny w [repozytorium GitHub](https://github.com/wkaminsk/strapi-reliable-webhooks). W lokalnym projekcie można zamiast tego użyć `file:packages/strapi-reliable-webhooks`.

## Konfiguracja

```ts
// config/plugins.ts
'reliable-webhooks': {
  enabled: true,
  config: {
    destinations: {
      primary: { url: env('WEBHOOK_URL'), secret: env('WEBHOOK_SECRET') },
    },
    pollMs: 1000, timeoutMs: 10000, leaseMs: 30000,
    maxAttempts: 6, retryBaseMs: 5000,
  },
},
```

Sekret musi mieć co najmniej 32 znaki. Konfiguracja celów i sekrety pozostają po stronie serwera. Plugin dopuszcza wyłącznie nazwy DNS przez HTTPS, bez przekierowań. Każda próba rozwiązuje nazwę ponownie, odrzuca adresy lokalne i zastrzeżone, a połączenie przypina do sprawdzonego publicznego IPv4. Obecnie IPv6 nie jest obsługiwany.

## Dodanie zdarzenia

```js
await strapi.plugin('reliable-webhooks').service('webhooks').enqueue({
  destination: 'primary',
  eventId: `order-${order.id}-paid`,
  eventType: 'order.paid',
  payload: { orderId: order.id },
});
```

Wywołuj `enqueue` po zatwierdzeniu operacji, która tworzy zdarzenie. Ten sam `eventId` dla tego samego celu zwraca istniejącą wysyłkę. Identyfikator nie może być ponownie użyty dla innej treści. Ładunek ma limit 256 kB i jest przechowywany w bazie, więc przesyłaj tylko dane potrzebne odbiorcy. Usuń niepotrzebne dane osobowe przed wywołaniem.

Żądanie ma nagłówki `X-Webhook-Id`, `Idempotency-Key` (oba równe `eventId`) i `X-Webhook-Signature: sha256=<HMAC>`, gdzie HMAC-SHA256 jest obliczany z dokładnych bajtów JSON żądania i sekretu celu. Odbiorca powinien zweryfikować podpis i zapamiętać `Idempotency-Key` przed wykonaniem skutku ubocznego.

Próby są ponawiane po 5, 10, 20, 40, 80 sekundach (przy ustawieniach domyślnych), maksymalnie sześć prób. Każde niepowodzenie HTTP poza 2xx jest ponawiane. Historia przechowuje kod i maksymalnie 2048 znaków odpowiedzi. Ręczne ponowienie wymaga uprawnienia `plugin::reliable-webhooks.retry`; odczyt wymaga `plugin::reliable-webhooks.read`. Ponowienie resetuje licznik bieżącego cyklu, zachowując historię.

Po restarcie wysyłki z wygasłą blokadą wracają do pracy. Przy wielu instancjach pobranie zadania używa warunkowej aktualizacji w bazie. Baza danych aplikacji musi być trwała; usunięcie bazy usuwa kolejkę. Zalecany jest osobny proces sprzątający stare rekordy zgodnie z polityką retencji danych organizacji.

## Testy

`npm test` uruchamia testy logiki kolejki i transportu. `npm run test:integration` uruchamia test na rzeczywistej bazie Strapi 5; wymaga zbudowanej aplikacji Strapi i jej zależności. Podaj ścieżkę aplikacji przez `STRAPI_APP_DIR`, jeśli repozytorium pluginu leży poza katalogiem `packages` tej aplikacji. Test używa osobnej bazy `.tmp/webhooks-integration.db` we wskazanej aplikacji oraz kontrolowanej odpowiedzi odbiorcy.
