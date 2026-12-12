# TASK-07 — Приёмка полной истории миграций на Supabase local stack

**Статус:** implemented and passing in Lab PR #4. Рабочий Supabase не подключался.

## Цель

Проверить, что историческая схема `supabase/schema.sql` и последовательность миграций 0001–0017 применяются не только на vanilla PostgreSQL, но и на локальном Supabase окружении с реальными платформенными расширениями.

## Реализация

- Runner: `tests/postgres/supabase-local-stack-acceptance.sh`.
- Workflow job: `supabase-local-stack-acceptance` внутри `.github/workflows/postgres-migrations.yml`.
- Supabase CLI закреплён на версии 3.6.0.
- Используется временный Supabase project/workdir с уникальным project ID и динамическими портами.
- Поднимаются PostgreSQL, Auth, Realtime, Kong и PostgREST. Studio, Storage API, Edge Runtime, Logflare, Vector и вспомогательные сервисы исключены.
- Применяется `supabase/schema.sql`, затем миграции 0001–0017 в порядке номеров.
- После 0013 добавляются тестовые driver/admin confirmations, чтобы проверить backfill миграции 0016.

## Безопасность

- Нет `supabase link`, hosted project ref, access token или подключения к рабочим Supabase projects.
- Временная копия только миграции 0010 заменяет тело cron job `notify-event-sync` на `select 1;`. Все исходные миграции в репозитории остаются неизменными.
- Реальные `pg_cron`, `pg_net` и Vault используются. Cron job registration выполняется на настоящем локальном расширении.
- Production URL из исходной миграции не попадает в SQL, применяемый тестом; HTTP-вызов к внешнему Supabase не выполняется.
- После завершения теста локальный stack останавливается.

## Приёмка

Проверено:
1. Supabase local stack запускается и проходит health checks.
2. Базовая схема и все миграции 0001–0017 применяются без SQL ошибок.
3. Legacy road event получает одну evidence-запись.
4. Новое водительское событие создаёт одну driver evidence-запись.
5. Два подтверждения сохраняются в history, но администратор не увеличивает independent confirmation count.
6. Регистрируются `notify-event-sync`, `cron-run-details-cleanup` и `data-retention`.
7. Установлены реальные `pg_cron` и `pg_net`; доступна схема Vault.
8. Полная PostgreSQL 16 acceptance job и обычный CI проходят параллельно.

## Последний успешный прогон

- Workflow run: `48961241067`.
- Head: `82a9ef80cf5247d25002f97a8b99e7580d99131d`.
- Jobs `supabase-local-stack-acceptance` и `migration-acceptance`: success.
- Обычный CI на том же head: success.

## Границы

Это reduced local stack, а не все сервисы Supabase: Storage API, Edge Runtime, Studio и вспомогательные контейнеры не поднимаются. Тест проверяет SQL-схему, DB/Auth/Realtime/API startup и расширения, но не end-to-end HTTP auth, Storage, Edge Functions или Telegram delivery.

Тест не является staging/production deployment. Никакие миграции не применялись к рабочей базе.
