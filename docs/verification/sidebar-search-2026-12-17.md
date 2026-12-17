# Sidebar, search and performance checks, 17 December 2026

These measurements compare local builds based on `0f33020577280d2c83b377e6493a3ccb08a6b9e2` with the working changes. They describe isolated service calls on one Windows machine. They do not measure end-to-end page opening, concurrent user capacity or production latency.

## PostgreSQL

Node 22.23.2 ran the compiled `PageAccessService` and `SearchService` with the application's PostgreSQL dialect and one connection. Each run used a fresh local PostgreSQL 18 container with temporary storage. The fixture had one workspace, a reader, flat pages, no explicit rules, and 300 matching files on one page. All files had the same text rank and seven repeating names. After one warmup, the twelve measured searches used offsets 0 through 275 in steps of 25. Sidebar figures also use twelve measured calls. Times are medians in milliseconds.

| Pages | Sidebar before | Sidebar after | File search before | File search after |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 5.69 | 4.56 | 11.98 | 9.42 |
| 10,000 | 23.18 | 11.44 | 30.24 | 8.77 |
| 65,532 | Parameter limit | 53.70 | Parameter limit | 8.34 |
| 100,000 | Parameter limit | 79.27 | Parameter limit | 8.64 |

Before the change, each completed search series returned 294 distinct IDs in 300 slots. The new order by rank, file name and ID returned 300 distinct IDs at each size. Sidebar rule queries keep the page set in PostgreSQL. File search evaluates matching page IDs and remembers decisions only during the request.

The regression suite adds explicit group and individual denies, an unreadable ancestor with a readable child, and 30 extra matching files on a denied page. It checks ordered IDs and the empty page beyond the result set. Run `node apps/client/e2e/database/run-live.mjs --postgres-only` after building.

## Pagination boundaries

The PostgreSQL API still accepts `limit` and `offset`. A cursor would need to bind the query, rank, file name, ID, and access context. The fixed-data test removes the observed ambiguity without changing existing clients. It provides no snapshot guarantee for concurrent inserts or edits. Measure deep offsets with many distinct and denied pages before changing the API.

On a separate isolated Typesense 30.2 instance, 300 identical matches with the same timestamp returned the same 300 unique IDs in the same order at batch sizes 25 and 100. This checks ordering for a fixed index. The index schema was unchanged. The existing `scripts/ci-typesense-memory-soak.mjs` check passed with 1,000 pages and 1,000 attachments over eight measured cycles.

## Browser and load harness

The sidebar case in Chromium, Firefox and WebKit injected HTTP 503 for the first continuation request on a space overview. The loaded node stayed visible, the failed request did not repeat automatically, and a manual retry showed the next node. The fixture controls sidebar results independently of database reference pickers, which also read page lists.

In a loopback Playwright experiment, eight warmups preceded 128 responses of approximately 128 KiB each. With bodies retained by the request context, Node's `arrayBuffers` increased by 16,782,976 bytes after explicit GC. With the new `timedGet` and response disposal, the measured delta was zero. This compares one allocation category over a short run.

The [staging performance profile](../PERFORMANCE_TESTING.md) remains a separate acceptance step. It requires identified images, matching resources, an authorized staging target and a comparable baseline. No staging load or production operation was performed.

## Remaining latency risk during Redis outages

The isolated Agent acceptance passed, including delivery after recovery. In its transition journal, the Redis proxy was disabled at 00:25:35.249 UTC and re-enabled at 00:29:47.395 UTC on 17 December 2026. The test waits for the send request and checks its queued status between those operations. The 252.146-second interval includes the request and test overhead. A read-only count in the temporary PostgreSQL database confirmed one queued run while the proxy was unavailable.

The normal send path awaits `AiRunService.enqueue` after saving the run. The queue connection uses `createRetryStrategy` with a 3–20 second delay, and the installed ioredis client defaults to 20 retries per request. These settings are consistent with the wait. The test does not isolate time spent in each call.

A separate follow-up should measure the request during an outage, bound the producer wait after the transaction commits, and verify that the existing recovery path delivers exactly one run after Redis returns. The implementation and retry policy of the AI queue were outside this change.
