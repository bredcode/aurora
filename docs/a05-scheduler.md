# A05 (#14) read-only scheduler

New /ops fixed interval scheduler and bounded tick. Latest-only catch-up, existing policies, no separate paid service. Explicit user authorization is needed before installing a Supabase Cron job calling `select public.v1_read_schedule_tick_scheduler(20);` and existing lease recovery. This migration installs neither extension nor job. Read-only scope; no external action. Prepared/committed effect on expired lease blocks rather than reopens. Remaining: calendar rules/timezone recurrence, exact binding handoff, retry backoff, workspace membership, actual scheduler logs, multiple-session test. D07/D11/D16/D23/D25/D26/T04/T07/T08/T17/T18 remain partial. PGlite test only, not production evidence.

Follow-up: select due rows before applying batch limit; stable UTC occurrence plus epoch identity prevents session timezone from duplicating a task. Regression seeds 22 future schedules before a due one.
