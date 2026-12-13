# Попутчик — Карта + Профиль

> Этот репозиторий — клон `alex57111/map-profile-app` (история сохранена,
> оригинал не меняется). Здесь ведётся миграция в Telegram Mini App.
> Актуальный статус, что сделано и что нет — всегда в `AGENT_LOG.md`,
> раздел "## Статус" вверху файла. Начинай новую сессию с его прочтения.

Фокус: только вкладки Карта и Профиль.

## Стек
- Vite + React 18 + TypeScript
- Leaflet + OSM
- OSRM маршрутизация
- Mock-режим (без Supabase)

## Запуск
```bash
npm install
npm run dev
```

## Тестовые логи (Cloudflare Worker)

Развёртывание Worker выполняется вручную через GitHub Actions:
**Actions → deploy-test-logs-worker → Run workflow**.

Для workflow нужен только GitHub Actions Secret `CLOUDFLARE_API_TOKEN`.
Cloudflare Account ID уже задан в workflow и не является секретом.

Перед первым развёртыванием обязательно сверить ID KV namespace в
`cloudflare/wrangler.toml` с namespace `map-profile-test-logs` в Cloudflare.
Не запускать deploy, пока совпадение не подтверждено: Worker использует
этот namespace для хранения тестовых событий.

Секреты `REPORT_TOKEN` и `GITHUB_DISPATCH_TOKEN` задаются отдельно
в настройках Cloudflare Worker; их значения нельзя коммитить в репозиторий.
