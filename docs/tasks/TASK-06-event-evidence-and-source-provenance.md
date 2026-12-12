# TASK-06 — История свидетельств и происхождение события

**Статус:** phase 1 implemented in PR; SQL migration is not applied.
**Цель:** знать, кто, когда и из какого источника сообщил информацию, не превращая `road_events` в журнал и не переписывая существующую архитектуру.

## Архитектурное решение

- `road_events` остаётся канонической карточкой события и текущей read-моделью.
- `event_evidence` — отдельный append-only журнал исходных сообщений/наблюдений.
- Идентичность версии сообщения: `source_name + source_event_id + source_revision`. Уникальный индекс PostgreSQL защищает от конкурентного повторного импорта.
- `source_name` — стабильный идентификатор конкретного feed/канала, а не только название поставщика.
- `source_event_id` — стабильный ID объекта у источника.
- `source_revision` — версия/изменение исходного сообщения. Для источников без версии интеграция должна передавать детерминированный fingerprint нормализованного payload.
- `observed_at` — время наблюдения у источника; `received_at` — время приёма сервером.
- `raw_payload` сохраняет исходный payload. External ingestion RPC отклоняет payload больше 32 KiB; table-level CHECK для этого ограничения нет, поэтому привилегированная прямая запись могла бы его обойти.
- Новое водительское событие автоматически получает свидетельство через DB trigger.
- Существующие события backfill-ятся с явной пометкой `legacy_backfill`; историческое происхождение, которого нет в старой схеме, не выдумывается.
- Внешнее свидетельство может быть записано отдельно или передано с уже известным `road_event_id`. Автоматическое сопоставление разных источников пока не выполняется.
- Исправления/новые версии — новые свидетельства, старые записи не UPDATE/DELETE.

## Реализовано в migration 0017

- Таблица `event_evidence`, RLS включён, прямой доступ клиентским ролям закрыт.
- Защита append-only на уровне БД.
- Backfill текущих `road_events`.
- Trigger для новых водительских сообщений.
- Service-role-only RPC `ingest_external_event_evidence`.
- Повторная доставка той же версии возвращает существующий ID и `inserted=false`, не перезаписывая payload.
- Новая версия того же source event создаёт отдельную запись.
- Источник ограничен стабильным именем, source ID и revision обязательны; для feed без ID/версии интеграция должна передавать детерминированный fingerprint.
- External ingestion RPC ограничивает payload 32 KiB; координаты, тип и длина описания валидируются. Это ограничение RPC, не table-level constraint.
- При передаче `road_event_id` RPC проверяет, что каноническая карточка существует.

## Не входит в phase 1

- Не подключаются новые внешние провайдеры.
- Не меняется текущий OSM client fetch и не превращаются клиентские OSM-зоны в пользовательские события.
- Нет автоматического пространственного объединения разных источников.
- Нет изменений голосования, подтверждений, TTL, Realtime или Telegram.
- Нет цифровых подписей: доверие обеспечивается серверной аутентификацией service_role и уникальным ключом источника; подписи можно рассмотреть только при появлении межсерверной модели угроз.

## Приёмка перед применением SQL

1. Новое событие водителя создаёт ровно одну evidence-запись.
2. Существующее событие после backfill имеет одну запись `legacy_backfill`.
3. Повторный внешний импорт с одинаковыми `source_name + source_event_id + source_revision` возвращает тот же ID и `inserted=false`.
4. Новая revision того же source event создаёт отдельную запись.
5. Два параллельных импорта одного ключа не создают дубликат.
6. Изменение/удаление evidence отклоняется триггером.
7. Невалидные координаты, тип, source ID/revision и payload отклоняются.
8. Обычные клиентские роли не могут читать или писать журнал напрямую.
9. Существующие `road_events`, `event_votes`, `event_confirms`, `event_confirmation_history` и Telegram-поток остаются без изменений.

## Автоматическая PostgreSQL-приёмка (Lab)

Добавлен workflow `.github/workflows/postgres-migrations.yml`, который поднимает временный PostgreSQL 16 и минимальную Supabase-совместимую схему. Он применяет 0015 → 0016 → 0017, выполняет SQL assertions, затем запускает rollback в обратном порядке и проверяет удаление объектов миграций.

Успешно проверено в GitHub Actions:
- 0015: повтор с тем же idempotency key и тем же payload возвращает прежнюю карточку; несовпадающий payload отклоняется.
- 0016: два разных водителя считаются независимо; администратор не учитывается; изменение роли задним числом не меняет историческую атрибуцию; удаление аккаунта пересчитывает счётчик.
- 0017: существующая карточка backfill-ится как `legacy_backfill`; новое событие водителя создаёт evidence; service-role RPC возвращает прежний ID при повторной доставке; новая revision создаёт отдельную запись.
- Конкурентные PostgreSQL-сессии: повторный `create_road_event` возвращает один ID; параллельный external ingestion создаёт ровно одну evidence-запись и возвращает один ID обоим вызовам.
- Негативные проверки RPC: невалидные source name / source event ID / revision / event type / координаты / description / размер payload отклоняются.
- Проверяется отсутствие прямых SELECT / INSERT / UPDATE / DELETE privileges у `anon` и `authenticated`; UPDATE и DELETE evidence отклоняются append-only trigger.
- Rollback 0017 → 0016 → 0015 выполняется успешно; тест проверяет удаление новых таблиц, колонок и overload.

Граница теста: используется минимальная схема для контрактов миграций 0015–0017, а не полный Supabase local stack и не вся история 0001–0014. Рабочий Supabase не подключается.

### Полная история схемы и миграций (Lab)

Добавлен отдельный прогон `tests/postgres/full-history-acceptance.sh`:
- создаёт отдельную временную БД PostgreSQL 16;
- применяет историческую базу `supabase/schema.sql`;
- применяет все миграции 0001–0017 в порядке номеров;
- проверяет legacy backfill, автоматическое driver evidence, сохранение истории админских подтверждений и исключение админа из независимого счётчика;
- проверяет регистрацию трёх cron job definitions.

Успешный прогон GitHub Actions: PostgreSQL migration acceptance, head `82d6e42c6e63771435d1fc90aa0c0b0465ce27a0`.

Ограничения этого прогона:
- PostgreSQL 16 настоящий; `pgcrypto` установлен реально.
- Supabase-managed `pg_net`, `pg_cron` и Vault представлены локальными совместимыми заглушками. Для миграции 0010 удаляются только две команды `CREATE EXTENSION`; cron/vault SQL выполняется против заглушек.
- Заглушки записывают задания/секреты, но не запускают расписание и не выполняют HTTP-запросы. Поэтому production URL из cron-команды не вызывается.
- Это подтверждает совместимость полной исторической SQL-схемы с миграциями 0001–0017 на PostgreSQL 16, но не является запуском полного Supabase local stack и не подтверждает совместимость реальных версий Supabase extensions.

### Проверка на disposable Supabase local stack

Добавлен второй job в существующий workflow: `supabase-local-stack-acceptance`. Успешный прогон:
- Workflow run `48961241067`, head `82a9ef80cf5247d25002f97a8b99e7580d99131d`.
- Supabase CLI `3.6.0`; локальный Supabase stack с PostgreSQL 15.20, Auth, Realtime, Kong и PostgREST. Studio, Storage API, Edge Runtime, Logflare, Vector и вспомогательные сервисы исключены.
- На настоящем локальном Supabase применены `supabase/schema.sql` и все миграции 0001–0017.
- Проверены legacy backfill, автоматическое driver evidence, независимый счётчик без админов и регистрация cron jobs.
- Реально установлены `pg_cron`, `pg_net`, используется локальный Supabase Vault; job definitions доступны через реальный `cron.job`.

Меры изоляции:
- Временный каталог и уникальный project ID на каждый GitHub run; порты выбираются динамически.
- Нет `supabase link`, hosted project ref, access token или подключения к рабочему Supabase.
- Временная копия только миграции 0010 сохраняет реальные extension/Vault/cron вызовы, но заменяет тело `notify-event-sync` на `select 1;`. Исходный SQL-файл не изменяется. Внешний HTTP-вызов на production URL не выполняется.
- Supabase stack останавливается после теста.

Граница: это reduced local stack с реальными DB/Auth/Realtime/API контейнерами и расширениями, но не полный запуск Storage, Edge Runtime и Studio. Это не production/staging test.

Детали зафиксированы также в `docs/tasks/TASK-07-supabase-local-stack-acceptance.md`.

## Риски и ограничения

- Backfill фиксирует только текущее состояние старой карточки; старую историю источников восстановить нельзя.
- `road_event_id` намеренно без FK: действующая `data_retention()` удаляет старые `road_events` через 3 дня после истечения. Свидетельство должно пережить удаление карточки.
- До migration 0018 `actor_id` и `raw_payload` сохранялись в evidence бессрочно; этот риск закрывается отдельным follow-up TASK-08 / Lab PR #8. Migration 0018 заменяет auth UUID на opaque actor key, удаляет mapping при account deletion и выносит raw payload в отдельную таблицу с 90-дневным сроком.
- `event_confirmation_history`, в отличие от `event_evidence`, удаляется каскадно при удалении пользователя или события; AFTER DELETE trigger пересчитывает независимый счётчик. Это нормальная текущая семантика миграции 0016, а не строгая неизменяемость при удалении.
- Внешний импорт пока не связан с канонической карточкой, если caller не передал уже известный `road_event_id`. Нельзя считать, что одна evidence-запись автоматически означает одно отдельное дорожное событие.
- Rollback удаляет журнал; перед откатом требуется экспорт/резервная копия.


## TASK-08 follow-up — Lab PR #8

Migration `0018_evidence_privacy_retention.sql` implements the approved B+C design without rewriting 0017:

- `event_actor_identity_map` maps active auth users to random opaque actor keys; account deletion cascades only the mapping.
- `event_evidence.actor_key` is retained without an FK; raw `actor_id` is removed. Orphan historical actor UUIDs become NULL rather than being copied.
- Raw payload moves to private `event_evidence_payloads`, with a 32 KiB table constraint and a 90-day expiry from `received_at`.
- Daily payload cleanup is scheduled at 03:27 UTC alongside the existing retention job. It deletes payload rows only; evidence source identity and deduplication keys remain.
- Duplicate ingestion after payload expiry returns the original evidence ID and does not recreate payload.
- Existing legacy payloads larger than 32 KiB are replaced during backfill with an explicit redaction marker.
- Rollback is intentionally guarded and lossy after account deletion or payload expiry; see `supabase/rollback/0018_evidence_privacy_retention_down.sql`.

Validation is being added to minimal PostgreSQL, full migration-history, and disposable Supabase local-stack acceptance. The migration is Lab-only and has not been applied to hosted Supabase.
