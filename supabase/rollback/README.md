# Откат изменений БД

git откатывает код, но НЕ базу. Миграции применяются вручную и только вперёд, поэтому
перед каждой новой миграцией здесь должна быть строка «как откатить».

| Миграция | Что делает | Как откатить |
|---|---|---|
| 0001 | TTL событий, антифрод | Автоотката нет (таблицы/политики) — только вручную по содержимому файла |
| 0002 | Хеш пароля админа (admin_config) | Не используется с 0005; откат не нужен |
| 0003 | Голосование: серия «нет», смена голоса | Повторно выполнить `vote_on_event` из `0001`/`schema.sql` прежней редакции (git history) |
| 0004 | Админ-голос, `leave_admin` | `drop function public.leave_admin();` + прежняя `vote_on_event` (git history) |
| 0005 | `become_admin` с паролем в коде | **Не откатывать**: прежний пароль скомпрометирован (был в публичном репозитории) |
| 0006 | `become_admin` с bcrypt-хешем | Сменить пароль: пересоздать функцию с новым хешем (`extensions.crypt`), сбросить `is_admin` |
| 0007 | Присутствие пользователей | `rollback/0007_user_presence_down.sql` |
| 0008 | Сообщения бота в группе (`event_tg_posts`, `geocode_cache`) | `rollback/0008_event_tg_posts_down.sql` (сообщения в группе останутся) |
| 0009 | Региональные темы: колонки `region_*` в `event_tg_posts` | `rollback/0009_event_tg_region_down.sql` (сообщения в группе останутся; сначала откатить функцию `notify-event` на v5, иначе она будет писать в удалённые колонки) |
| 0010 | Планировщик удаления сообщений бота (pg_cron каждые 30 с, `tg_posts_due`, секрет в vault) | `rollback/0010_tg_sync_cron_down.sql` (сначала функцию `notify-event` на v6; без cron удаление снова только от клиента) |
| 0011 | Ночная очистка журнала `cron.job_run_details` | `rollback/0011_cron_log_cleanup_down.sql` |
| 0012 | Тихий лимит голосов: 1 в 30 с для не-админов (`vote_on_event`) | `rollback/0012_vote_silent_30s_down.sql` |
| 0013 | Только вход через Telegram (`assert_real_user`), валидация и лимит `create_road_event`, журнал `event_confirms` для `confirm_event_relevant`; запрет анонимов в `vote_on_event`, `report_presence` | `rollback/0013_telegram_only_limits_down.sql` |
| 0015 | Идемпотентное создание событий: `client_request_id` и 9-аргументная RPC; старые клиенты используют 8-аргументную обёртку | Сначала откатить клиент к старому вызову; восстановить тело `create_road_event` из 0013; затем `rollback/0015_event_create_idempotency_down.sql` |
| 0016 | Подсчёт независимых подтверждений и append-only история `event_confirmation_history`; автор не считается подтверждающим | `rollback/0016_independent_event_confirmations_down.sql` (сначала откатить клиентскую версию, если она использует новые поля) |
| 0017 | Append-only журнал происхождения водительских и внешних сообщений; дедупликация по source identity + revision | `rollback/0017_event_evidence_provenance_down.sql` (сначала экспортировать `event_evidence`: откат удаляет журнал) |
| 0018 | Псевдонимизация авторов evidence, отдельное хранение raw payload на 90 дней, сохранение source dedup identity | `rollback/0018_evidence_privacy_retention_down.sql` — **потерянный откат**: сначала экспортировать `event_evidence`, `event_actor_identity_map`, `event_evidence_payloads`; в той же SQL-сессии явно выполнить `SET app.allow_lossy_event_evidence_rollback = 'yes';`. Удалённые аккаунтные mapping и истёкшие payload восстановить нельзя. |

Edge Function `telegram-auth`: откат — задеплоить прежнюю версию из git или удалить функцию
в Dashboard; клиент при любой ошибке входит анонимно, так что приложение продолжит работать.

Edge Function `notify-event` (бот → группа): откат — задеплоить файлы `supabase/functions/notify-event/` из нужной ветки/коммита
(`format.ts` + `index.ts`) либо удалить функцию в Dashboard; клиент вызывает её «выстрелил и забыл», так что без неё
приложение работает, просто бот молчит. Отключить бота без удаления функции: удалить секрет `TELEGRAM_BOT_TOKEN` не нужно —
достаточно откатить клиент (`src/lib/notifyEvent.ts`) на коммит до v2.32 (`6e458b8` и ранее).

## Автоматическая проверка миграций 0015–0018

В Lab есть workflow `.github/workflows/postgres-migrations.yml`: он применяет 0015 → 0016 → 0017 → 0018 на одноразовом PostgreSQL 16, запускает acceptance assertions, затем проверяет guarded rollback 0018 → 0017 → 0016 → 0015. Это тестовая минимальная Supabase-совместимая схема, не рабочая БД и не полный запуск миграций 0001–0014. Успешный прогон не является разрешением на применение SQL к Supabase.

## Стабильная точка
**ветка `release/v2.38` (коммит `c37a278`)** — проверено Alex на устройствах: вход через Telegram, ЧАТ, присутствие админа, бот в
группе с адресом («г. Орёл, …» / «Знаменка (Орловский р-н), …»), привязка к дороге, кэш тайлов. Откат кода: `git checkout release/v2.38`
(или `git reset --hard c37a278` на main — только по явному решению; ветку `release/v2.38` не менять). Функции Supabase: `telegram-auth` v1, `notify-event` v5
(исходники из этой ветки = задеплоенные). БД: применены миграции до 0008 включительно.
PMTiles (`VITE_PMTILES_URL`) выключен — на поведение не влияет.

Порядок безопасной миграции: сначала на staging-проекте (если есть), потом на боевом;
в `AGENT_LOG.md` писать, что применено и когда.
